// Finds the widgets in an answer and parses them (INF-5). An answer is Markdown with blocks such as
//
//   <widget title="Shopping">
//     <stepper name="guests" value={5}/>
//     {@const kg = guests * 0.4}
//     <row label="Lamb" value={num(kg, 1) + " kg"}/>
//     {#if guests > 8} … {:else} … {/if}   {#each list as item, i} … {/each}
//   </widget>
//   <app title="Snake"> …HTML… </app>
//
// Works on half-written text: whatever isn't complete at the end (a tag, an expression) is left out and
// open elements are closed. Never throws: what can't be read is dropped and noted in `problems`.
// Tags in code blocks are code; only a line that starts with the tag starts a widget.

import { ALIASES, BARE, coerce, specOf } from "./catalog";
import { matchBrace, parseExpr, parsePattern, Run, type Node, type Pattern } from "./expr";
import { continues } from "@/lib/continues";
import { PHOTO_TAGS, type PhotoTag, readPhotoTag } from "@/lib/photos";
import { looksLikePlot } from "./plot";

export type Piece = string | Node;
/** A property: text with expressions in it (`label="For {n} people"`), one expression (`value={n * 2}`),
 * or just its name (`both`). */
export type Attr = { parts: Piece[] } | { expr: Node } | { flag: true };

export interface El {
  k: "el";
  tag: string;
  attrs: Record<string, Attr>;
  kids: WNode[];
  /** The content of a tag with its own notation (machine, graph, tree). */
  source: string;
  /** Its closing tag has arrived (or it has none). */
  done: boolean;
}
export type WNode =
  | El
  | { k: "text"; parts: Piece[]; /** Where it starts in the answer, when it's shown exactly as written. */ at: number | null }
  | { k: "if"; arms: Array<{ c: Node | null; kids: WNode[] }> }
  | { k: "each"; list: Node; item: Pattern; index: string | null; kids: WNode[]; other: WNode[] }
  | { k: "const"; p: Pattern; v: Node }
  | { k: "app"; app: AppSource };

export interface AppSource {
  title: string;
  height: number | null;
  html: string;
  done: boolean;
}

export type Segment =
  | { kind: "md"; text: string; start: number; end: number }
  | { kind: "widget"; el: El; start: number; end: number; done: boolean; problems: Problem[] }
  | { kind: "app"; app: AppSource; start: number; end: number; done: boolean }
  | { kind: "photos"; tag: PhotoTag; start: number; end: number; done: true };

export interface Problem {
  /** "tag": an unknown tag; "prop": an unknown property or a value of the wrong type; "expr": an
   * expression that can't be read; "shape": unbalanced or misplaced. */
  kind: "tag" | "prop" | "expr" | "shape";
  what: string;
}

const MAX_NODES = 3000;
const MAX_DEPTH = 40;
const TAG_NAME = /[A-Za-z][\w-]*/y;
const ATTR_NAME = /[A-Za-z_:@][\w:.-]*/y;

/** Inline HTML the model may use in text → Markdown. */
const INLINE: Record<string, string> = { b: "**", strong: "**", i: "*", em: "*", code: "`", br: "\n\n", p: "\n\n", div: "\n\n", ul: "\n\n", ol: "\n\n", span: "" };

type Tag = { name: string; attrs: Record<string, Attr>; close: boolean; self: boolean };
type Ended = { kids: WNode[]; ended: string | null };

class WidgetParser {
  problems: Problem[] = [];
  private nodes = 0;
  /** What's open around the current place, by the name its end would have. */
  private open: string[] = [];
  /** The condition of the {:else if …} that just ended a block ("" for {:else}). */
  private elseIf = "";

  constructor(private readonly s: string, private i: number, private readonly end: number, private readonly final: boolean) {}

  get pos() {
    return this.i;
  }
  private note(kind: Problem["kind"], what: string) {
    if (this.problems.length < 50) this.problems.push({ kind, what: what.replace(/\s+/g, " ").slice(0, 160) });
  }

  private expr(src: string): Node | null {
    try {
      return parseExpr(src.trim());
    } catch (e) {
      this.note("expr", `${src.trim()}: ${(e as Error).message}`);
      return null;
    }
  }

  /** Text with `{…}` in it: the parts between braces are expressions. With `template`, "${n}" is too. */
  private pieces(raw: string, template: boolean): Piece[] {
    const out: Piece[] = [];
    let text = "";
    let i = 0;
    while (i < raw.length) {
      const c = raw[i]!;
      if (c === "\\" && (raw[i + 1] === "{" || raw[i + 1] === "}")) {
        text += raw[i + 1];
        i += 2;
        continue;
      }
      const open = c === "{" ? i : template && c === "$" && raw[i + 1] === "{" ? i + 1 : -1;
      const close = open < 0 ? -1 : matchBrace(raw, open);
      if (close < 0) {
        text += c;
        i++;
        continue;
      }
      const e = this.expr(raw.slice(open + 1, close));
      if (text) out.push(text);
      text = "";
      if (e) out.push(e);
      i = close + 1;
    }
    if (text) out.push(text);
    return out;
  }

  /** Reads a tag at `<` and moves past it. "cut": it isn't complete yet; null: not a tag. */
  tag(): Tag | "cut" | null {
    const { s, end } = this;
    let i = this.i + 1;
    const space = () => {
      while (i < end && /[\s,]/.test(s[i]!)) i++;
      return i < end;
    };
    const close = s[i] === "/";
    if (close) i++;
    if (i >= end) return "cut";
    TAG_NAME.lastIndex = i;
    const m = TAG_NAME.exec(s);
    if (!m) return null;
    i += m[0].length;
    if (i >= end) return "cut";
    if (!/[\s/>]/.test(s[i]!)) return null;
    const name = m[0].toLowerCase();
    const attrs: Record<string, Attr> = {};
    for (;;) {
      if (!space()) return "cut";
      const c = s[i]!;
      if (c === ">") {
        this.i = i + 1;
        return { name, attrs, close, self: false };
      }
      if (c === "/") {
        i++;
        if (!space()) return "cut";
        if (s[i] === ">") {
          this.i = i + 1;
          return { name, attrs, close, self: true };
        }
        continue;
      }
      ATTR_NAME.lastIndex = i;
      const an = ATTR_NAME.exec(s);
      if (!an) {
        // {...props} or a stray character: skip it.
        const e = c === "{" ? matchBrace(s, i) : i;
        if (e < 0 || e >= end) return "cut";
        i = e + 1;
        this.note("shape", `<${name}>: unexpected text in the tag`);
        continue;
      }
      const key = an[0].replace(/^bind:/, "");
      i += an[0].length;
      if (!space()) return "cut";
      if (s[i] !== "=") {
        attrs[key] = { flag: true };
        continue;
      }
      i++;
      if (!space()) return "cut";
      const q = s[i]!;
      if (q === "{") {
        const e = matchBrace(s, i);
        if (e < 0 || e >= end) return "cut";
        const v = this.expr(s.slice(i + 1, e));
        if (v) attrs[key] = { expr: v };
        i = e + 1;
      } else if (q === '"' || q === "'") {
        // The closing quote, not counting quotes inside {…}: label="For {n > 1 ? "them" : "you"}".
        let e = i + 1;
        while (e < end && s[e] !== q) {
          if (s[e] === "{") {
            const b = matchBrace(s, e);
            if (b > 0 && b < end && !s.slice(e, b).includes("\n") && !/["']\s*\/?>/.test(s.slice(e, b))) e = b;
          }
          e++;
        }
        if (e >= end) return "cut";
        const raw = s.slice(i + 1, e);
        attrs[key] = { parts: raw.includes("{") ? this.pieces(raw, key === "ask" || key === "prompt") : [raw] };
        i = e + 1;
      } else {
        let e = i;
        while (e < end && !/[\s>]/.test(s[e]!)) e++;
        if (e >= end) return "cut";
        if (s[e] === ">" && s[e - 1] === "/") e--;
        attrs[key] = { parts: [s.slice(i, e)] };
        i = Math.max(e, i + 1);
      }
    }
  }

  private element(name: string, raw: Record<string, Attr>): El | null {
    // <card> is a section, but one with two sides is a flashcard.
    if (name === "card" && ("front" in raw || "back" in raw)) name = "flashcard";
    const alias = Object.hasOwn(ALIASES, name) ? ALIASES[name] : undefined;
    const tag = alias?.tag ?? name;
    const spec = specOf(tag);
    if (!spec) return null;
    const attrs: Record<string, Attr> = {};
    for (const [k, v] of Object.entries(alias?.props ?? {})) attrs[k] = { parts: [v] };
    for (const [k0, v] of Object.entries(raw)) {
      const k = Object.hasOwn(spec.props, k0) ? k0 : spec.also && Object.hasOwn(spec.also, k0) ? spec.also[k0]! : null;
      if (k === null) {
        if (!/^(class|className|id|key|style|bind|aria-.*)$/.test(k0)) this.note("prop", `<${tag}> has no "${k0}"`);
        continue;
      }
      // Fixed values are checked now, the others whenever they're worked out.
      if ("parts" in v && v.parts.length === 1 && typeof v.parts[0] === "string" && v.parts[0] !== "" && coerce(spec.props[k]!, v.parts[0], new Run()) === undefined) {
        this.note("prop", `<${tag}> ${k}="${v.parts[0]}"`);
        continue;
      }
      if (!(k in attrs) || k === k0) attrs[k] = v;
    }
    return { k: "el", tag, attrs, kids: [], source: "", done: false };
  }

  /** The content up to the end that `stop` accepts; with `one`, up to the first element. */
  private kids(stop: string[], depth: number, one = false): Ended {
    const { s, end } = this;
    const out: WNode[] = [];
    // Text so far: `extra` holds what's been rewritten, then the source from `from`.
    let from = this.i;
    let extra: string | null = null;
    const flush = (upTo: number) => {
      const raw = (extra ?? "") + s.slice(from, upTo);
      const exact = extra === null;
      const at = from;
      extra = null;
      from = upTo;
      if (!raw.trim() || one) return;
      const { text, lead } = tidy(raw);
      const parts = text.includes("{") ? this.pieces(text, false) : [text];
      if (parts.length) out.push({ k: "text", parts, at: exact && lead !== null && !text.includes("{") ? at + lead : null });
    };
    const rewrite = (upTo: number, by: string, next: number) => {
      extra = (extra ?? "") + s.slice(from, upTo) + by;
      this.i = from = next;
    };
    const cut = (at: number): Ended => {
      flush(at);
      this.i = end;
      return { kids: out, ended: null };
    };
    /** An end that isn't ours: leave it to the element outside, if there is one waiting for it. */
    const outer = (what: string, at: number, name: string): boolean => {
      if (!this.open.includes(what)) return false;
      this.note("shape", `${name} closes something further out`);
      this.i = at;
      return true;
    };

    while (this.i < end) {
      if (one && out.length) break;
      const at = this.i;
      const c = s[at]!;
      if (c === "<") {
        if (s.startsWith("<!--", at)) {
          const e = s.indexOf("-->", at);
          if (e < 0 || e >= end) return cut(at);
          rewrite(at, "", e + 3);
          continue;
        }
        const t = this.tag();
        if (t === "cut") return cut(at);
        if (t === null) {
          this.i = at + 1;
          continue;
        }
        const next = this.i;
        if (Object.hasOwn(INLINE, t.name)) {
          rewrite(at, INLINE[t.name]!, next);
          continue;
        }
        flush(at);
        from = next;
        if (t.close) {
          const own = `/${ALIASES[t.name]?.tag ?? t.name}`;
          if (stop.includes(own)) return { kids: out, ended: own };
          if (outer(own, at, `</${t.name}>`)) return { kids: out, ended: null };
          const known = specOf(own.slice(1));
          if (known && !known.single) this.note("shape", `stray </${t.name}>`);
          continue;
        }
        if (t.name === "widget") {
          // A new widget starts: the one before was never closed.
          this.note("shape", "<widget> inside a widget");
          this.i = at;
          return { kids: out, ended: null };
        }
        if (t.name === "app") {
          const r = readApp(s, next, end, t);
          out.push({ k: "app", app: r.app });
          this.i = from = r.end;
          continue;
        }
        const el = this.element(t.name, t.attrs);
        if (!el) {
          this.note("tag", `<${t.name}>`);
          continue; // its content stays, the tag goes
        }
        if (++this.nodes > MAX_NODES || depth > MAX_DEPTH) continue;
        out.push(el);
        const spec = specOf(el.tag)!;
        if (t.self || spec.single) {
          el.done = true;
          continue;
        }
        if (spec.raw) {
          const re = new RegExp(`</\\s*(?:${t.name}|${el.tag})\\s*>`, "gi");
          re.lastIndex = next;
          const m = re.exec(s);
          // Never closed: up to the end of the widget.
          const w = this.final && !m ? s.slice(0, end).indexOf("</widget", next) : -1;
          const to = m && m.index < end ? m.index : w >= 0 ? w : end;
          el.source = s.slice(next, to);
          el.done = !!m || this.final;
          if (!m && this.final) this.note("shape", `<${t.name}> is never closed`);
          // Equations in a <graph>: meant for the x/y plane.
          if (el.tag === "graph" && looksLikePlot(el.source)) out[out.length - 1] = { ...this.element("plot", t.attrs)!, source: el.source, done: el.done };
          this.i = from = m && m.index < end ? m.index + m[0].length : to;
          continue;
        }
        const own = `/${el.tag}`;
        this.open.push(own);
        const r = this.kids([own], depth + 1);
        this.open.pop();
        el.kids = r.kids;
        el.done = r.ended !== null;
        if (!el.done && this.final) this.note("shape", `<${t.name}> is never closed`);
        from = this.i;
        continue;
      }
      if (c === "\\") {
        this.i += 2;
        continue;
      }
      if (c === "{") {
        const close = matchBrace(s, at);
        if (close < 0 || close >= end) {
          if (!this.final) return cut(at);
          this.i++;
          continue;
        }
        const body = s.slice(at + 1, close).trim();
        const kind = (/^(?:[#:/@]\s*[a-z]+|\/\*)/.exec(body)?.[0] ?? "").replace(/\s/g, "");
        this.i = close + 1;
        if (!kind) continue; // an expression in the text
        flush(at);
        from = this.i;
        if (kind === "/*") continue;
        const rest = body.replace(/^[#:/@]\s*[a-z]+/, "").trim();
        if (kind === "@const" || kind === "@let") {
          const eq = assignAt(rest);
          try {
            if (eq < 0) throw new Error("not a name = value");
            out.push({ k: "const", p: parsePattern(rest.slice(0, eq).trim()), v: parseExpr(rest.slice(eq + 1).trim()) });
          } catch (e) {
            this.note("expr", `{${body}}: ${(e as Error).message}`);
          }
          continue;
        }
        if (kind === "#if") {
          const node: Extract<WNode, { k: "if" }> = { k: "if", arms: [] };
          out.push(node);
          let cond: string | null = rest;
          this.open.push("/if");
          for (;;) {
            // An unreadable condition: that part never shows.
            const c0: Node | null = cond === null ? null : (this.expr(cond) ?? { t: "lit", v: false });
            const r = this.kids(cond === null ? ["/if"] : [":else", "/if"], depth + 1);
            node.arms.push({ c: c0, kids: r.kids });
            if (r.ended !== ":else") {
              if (!r.ended && this.final) this.note("shape", "{#if} without {/if}");
              break;
            }
            cond = this.elseIf || null;
          }
          this.open.pop();
          from = this.i;
          continue;
        }
        if (kind === "#each") {
          let node: Extract<WNode, { k: "each" }> | null = null;
          const as = rest.lastIndexOf(" as ");
          try {
            if (as < 0) throw new Error("not a list as item");
            const { item, index } = splitEach(rest.slice(as + 4));
            node = { k: "each", list: parseExpr(rest.slice(0, as).trim()), item: parsePattern(item), index, kids: [], other: [] };
            out.push(node);
          } catch (e) {
            this.note("expr", `{${body}}: ${(e as Error).message}`);
          }
          this.open.push("/each");
          let r = this.kids([":else", "/each"], depth + 1);
          if (node) node.kids = r.kids;
          if (r.ended === ":else") {
            r = this.kids(["/each"], depth + 1);
            if (node) node.other = r.kids;
          }
          this.open.pop();
          if (!r.ended && this.final) this.note("shape", "{#each} without {/each}");
          from = this.i;
          continue;
        }
        if (kind === ":else" || kind === "/if" || kind === "/each") {
          this.elseIf = kind === ":else" ? rest.replace(/^if\b\s*/, "") : "";
          if (stop.includes(kind)) return { kids: out, ended: kind };
          if (outer(kind === ":else" ? "/if" : kind, at, `{${kind}}`)) return { kids: out, ended: null };
          this.note("shape", `stray {${body}}`);
          continue;
        }
        this.note("shape", `unknown {${body.slice(0, 40)}}`);
        continue;
      }
      this.i++;
    }
    flush(this.i > end ? end : this.i);
    return { kids: out, ended: null };
  }

  /** The widget at the current position, or null when it can't be read. With `bare`: the catalog
   * elements that follow each other here without <widget> around them. */
  widget(bare: boolean): El | null {
    if (bare) {
      const kids: WNode[] = [];
      for (let to = this.i; ; to = this.i) {
        while (to < this.end && /\s/.test(this.s[to]!)) to++;
        const m = /^(?:<([A-Za-z]+)[\s/>]|\{[#@])/.exec(this.s.slice(to, to + 40));
        const name = m?.[1]?.toLowerCase();
        if (!m || (name && !specOf(ALIASES[name]?.tag ?? name)) || name === "widget") break;
        this.i = to;
        const r = this.kids([], 1, true);
        kids.push(...r.kids);
        if (this.i <= to) break;
        if (r.kids.length === 0) break;
      }
      const els = kids.filter((k) => k.k === "el");
      if (els.length === 0) return null;
      this.note("shape", `<${els[0]!.tag}> without <widget>`);
      return { k: "el", tag: "widget", attrs: {}, kids, source: "", done: els.every((e) => e.done) };
    }
    const t = this.tag();
    if (!t || t === "cut") return null;
    const el = this.element("widget", t.attrs)!;
    if (t.self) {
      el.done = true;
      return el;
    }
    this.open.push("/widget");
    const r = this.kids(["/widget"], 1);
    this.open.pop();
    el.kids = r.kids;
    el.done = r.ended !== null;
    if (!el.done && this.final) this.note("shape", "<widget> is never closed");
    return el;
  }
}

/** Where the "=" of `name = value` is ("==", "=>", "<=" aren't one), or -1. */
function assignAt(src: string): number {
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth--;
    else if (c === "=" && depth === 0) return /[=>]/.test(src[i + 1] ?? "") ? -1 : i;
  }
  return -1;
}

/** "item, i (item.id)" → the pattern and the index's name. */
function splitEach(src: string): { item: string; index: string | null } {
  let s = src.trim().replace(/\s*\([^()]*\)$/, "");
  if (!s) s = src.trim();
  if (/^\([\s\S]*\)$/.test(s)) s = s.slice(1, -1); // (item, i)
  const m = /^([\s\S]*?)\s*,\s*([A-Za-z_$][\w$]*)$/.exec(s);
  // "[a, b]" has its comma inside the brackets.
  const count = (x: string, re: RegExp) => x.match(re)?.length ?? 0;
  if (m && count(m[1]!, /[[{]/g) === count(m[1]!, /[\]}]/g)) return { item: m[1]!, index: m[2]! };
  return { item: s, index: null };
}

/** Text from inside a widget without its indentation. `lead`: how many characters were taken off the
 * front, or null when more than the ends changed. */
function tidy(raw: string): { text: string; lead: number | null } {
  const text = raw.trim();
  if (!text.includes("\n")) return { text, lead: raw.length - raw.trimStart().length };
  const lines = raw.trimEnd().split("\n");
  // The first line counts only if the text starts on a line of its own.
  const counted = lines.slice(lines[0]!.trim() ? 1 : 0).filter((l) => l.trim());
  const indent = Math.min(...counted.map((l) => l.length - l.trimStart().length));
  return { text: lines.map((l, i) => (i === 0 ? l.trimStart() : l.slice(Math.min(indent, l.length - l.trimStart().length)))).join("\n").trim(), lead: null };
}

const fixedText = (a: Attr | undefined) =>
  !a ? "" : "parts" in a ? a.parts.filter((p) => typeof p === "string").join("") : "expr" in a && a.expr.t === "lit" ? String(a.expr.v ?? "") : "";

/** What only a web page has. The model sometimes writes one in <widget> instead of <app>. */
const PAGE_START = /^\s*(?:`{3,}[a-z]*[ \t]*\n\s*)?(?:<!--[\s\S]*?-->\s*)*<(?:!doctype|html|head|body|style|script|meta|link)\b/i;
const PAGE_PART = /^[ \t]*<(?:style|script)\b/im;
/** Whether what follows a <widget> tag is a web page. */
function isPage(s: string, from: number): boolean {
  if (PAGE_START.test(s.slice(from, from + 2000))) return true;
  const end = s.slice(from).search(/<\/widget\s*>/i);
  return PAGE_PART.test(end < 0 ? s.slice(from) : s.slice(from, from + end));
}

/** An app's HTML, from the end of its opening tag (<app>, or <widget> around a web page). */
function readApp(s: string, from: number, end: number, t: Tag): { app: AppSource; end: number } {
  const title = (fixedText(t.attrs.title) || fixedText(t.attrs.name) || fixedText(t.attrs.label)).slice(0, 120);
  const h = Number.parseFloat(fixedText(t.attrs.height));
  const height = Number.isFinite(h) && h > 0 ? h : null;
  if (t.self) return { app: { title, height, html: "", done: true }, end: from };
  const re = t.name === "widget" ? /<\/(?:widget|app)\s*>/gi : /<\/app\s*>/gi;
  re.lastIndex = from;
  const m = re.exec(s);
  const done = !!m && m.index + m[0].length <= end;
  // The model may put the HTML in a code block inside the tag.
  const html = s.slice(from, done ? m.index : end).replace(/^\s*```[a-z]*[ \t]*\n/i, "").replace(/\n[ \t]*```\s*$/, "").trim();
  return { app: { title, height, html, done }, end: done ? m.index + m[0].length : end };
}

const FENCE = /^[ \t]*(?:(?:[-*+]|\d+[.)]|>)[ \t]*)*(`{3,}|~{3,})(.*)$/;

/**
 * The answer in pieces: Markdown, widgets and apps, in order. `final`: the text won't grow (nothing is
 * held back for being unfinished).
 */
export function parseAnswer(text: string, final: boolean): Segment[] {
  return readAnswer(text, final, { i: 0, mdFrom: 0, fence: "", out: [] }).out;
}

/** How far an answer has been read: everything before `i` is decided, whatever comes after it. */
interface Mark {
  i: number;
  mdFrom: number;
  fence: string;
  out: Segment[];
}

/** An answer that is being written: only what's new is read again, and finished widgets stay the same objects. */
export class AnswerReader {
  private text = "";
  private mark: Mark = { i: 0, mdFrom: 0, fence: "", out: [] };
  /** `grows`: it's being written, so it can only have got longer. */
  read(text: string, final: boolean, grows = false): Segment[] {
    if (!(grows ? continues(text, this.text) : text.startsWith(this.text))) this.mark = { i: 0, mdFrom: 0, fence: "", out: [] };
    this.text = text;
    const { out, mark } = readAnswer(text, final, this.mark);
    if (!final) this.mark = mark;
    return out;
  }
}

function readAnswer(text: string, final: boolean, from: Mark): { out: Segment[]; mark: Mark } {
  const out = from.out.slice();
  let { i, mdFrom, fence } = from;
  let mark = from;
  const settled = () => {
    mark = { i, mdFrom, fence, out: out.length === mark.out.length ? mark.out : out.slice() };
  };
  const done = () => ({ out, mark });
  const md = (to: number) => {
    if (text.slice(mdFrom, to).trim()) out.push({ kind: "md", text: text.slice(mdFrom, to), start: mdFrom, end: to });
  };
  while (i < text.length) {
    let le = text.indexOf("\n", i);
    if (le < 0) le = text.length;
    const line = text.slice(i, le);
    const next = le + 1;
    const f = FENCE.exec(line);
    if (f) {
      const mark = f[1]!;
      if (!fence) {
        if (!(mark[0] === "`" && f[2]!.includes("`"))) fence = mark;
      } else if (mark[0] === fence[0] && mark.length >= fence.length && !f[2]!.trim()) fence = "";
    }
    const m = fence ? null : /^ {0,3}<([A-Za-z]*)(?=[\s/>]|$)/.exec(line);
    if (!m && le < text.length) {
      i = next;
      settled();
      continue;
    }
    // "<", "<wid", "<widget" at the very end: maybe a widget soon.
    if (m && !final && i + m[0].length === text.length && [...BARE, ...PHOTO_TAGS, "widget", "app"].some((t) => t.startsWith(m[1]!.toLowerCase()))) {
      md(i);
      return done();
    }
    const name = m?.[1]!.toLowerCase() ?? "";
    if (PHOTO_TAGS.includes(name)) {
      const tag = readPhotoTag(line);
      if (tag) {
        md(i);
        i = mdFrom = i + tag.end;
        out.push({ kind: "photos", tag: { query: tag.query, count: tag.count }, start: i - tag.end + line.indexOf("<"), end: i, done: true });
        if (le < text.length) settled();
      } else if (le === text.length && !line.includes(">")) {
        md(i); // unfinished
        return done();
      } else i = next;
      continue;
    }
    if (name !== "widget" && name !== "app" && !BARE.has(name)) {
      i = next;
      continue;
    }
    const at = i + line.indexOf("<");
    const p = new WidgetParser(text, at, text.length, final);
    let seg: Segment | null = null;
    let page = name === "app";
    if (name === "widget") {
      const peek = new WidgetParser(text, at, text.length, final);
      const t = peek.tag();
      if (t && t !== "cut" && !t.self) {
        page = isPage(text, peek.pos);
        // Its first tag decides: wait for it.
        if (!page && !final && /^\s*(?:<[a-z!]*)?$/i.test(text.slice(peek.pos))) {
          md(i);
          return done();
        }
      }
    }
    if (page) {
      const t = p.tag();
      if (t && t !== "cut") {
        const r = readApp(text, p.pos, text.length, t);
        seg = { kind: "app", app: r.app, start: at, end: r.end, done: r.app.done };
      }
    } else {
      const el = p.widget(name !== "widget");
      if (el) seg = { kind: "widget", el, start: at, end: Math.max(p.pos, at + 1), done: el.done, problems: p.problems };
    }
    if (seg) {
      md(i);
      out.push(seg);
      i = mdFrom = seg.end;
      if (seg.done) settled();
    } else if (final) i = next; // an opening tag that never ends: shown as it is
    else {
      md(i);
      return done();
    }
  }
  md(text.length);
  return done();
}

/** A quick check whether the text can have a widget at all. */
export const mayHaveWidgets = (text: string) => /(?:^|\n) {0,3}<[A-Za-z]*/.test(text);
