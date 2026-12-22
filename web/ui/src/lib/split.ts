// Cuts a growing Markdown text into parts that can be drawn on their own, so a very long reply costs no more per new
// letter than its last part. No React here, so it can be tested with bun test (split.test.ts; that the parts look
// exactly like the whole is proven in components/segments-check.tsx).
//
// It reads the text line by line, once, and remembers where it was. A part ends only where Markdown is closed: where a
// new block starts at the top level, never inside a fence, a list, a table, a quote, HTML or a formula. Unsure means no
// cut. The kinds:
//   md     paragraphs, headings and other small blocks, together until there's enough of them
//   code   one fenced block, which needs no Markdown parser
//   list, table, quote   one block; a long one has several pieces, each a run of whole items, rows or paragraphs
//   wall   a very long paragraph; its pieces end after a sentence with nothing (**, `, [, $ …) open
//   note   a footnote's text: shown at the end of the answer, not where it stands
// The pieces of one block are drawn inside one <ol>, <table>, <blockquote> or <p> (components/Segments.tsx).

import { continues } from "./continues";
import { scanMath } from "./math";
import { isNumeric, NO_VALUE } from "./table-cells";

export type PartKind = "md" | "code" | "list" | "table" | "quote" | "wall" | "note";

export interface Piece {
  /** Where it is in the text. */
  start: number;
  end: number;
  text: string;
  /** Put before the text for the parser: the header of a table. */
  lead: string;
  /** In a list: how many items come before it. */
  items: number;
}

export interface Code {
  lang: string;
  /** What follows the language on the fence's line. */
  meta: string;
  text: string;
  /** Its closing fence is there. */
  closed: boolean;
}

export interface Part {
  kind: PartKind;
  start: number;
  end: number;
  /** One, or several for a long list, table, quote or paragraph. */
  pieces: Piece[];
  code?: Code;
  /** A list with room between its items: that counts for all of them, wherever the empty line is. */
  loose?: boolean;
  /** Table columns with only numbers in them. */
  numeric?: boolean[];
}

/** Small blocks are drawn together until they have this many characters. */
const MD_MIN = 1500;
/** A list, table or quote is cut after this many. */
const PIECE_MIN = 1000;
/** A paragraph longer than this is cut. */
const WALL_MIN = 3000;
/** Finished parts are kept in groups of this many, so React compares groups instead of thousands of parts. */
export const GROUP = 16;

const BLANK = /^[ \t]*$/;
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const QUOTE = /^ {0,3}> ?/;
const MARKER = /^([ \t]*)(?:([-+*])|(\d{1,9})([.)]))([ \t]+|$)/;
const TABLE_LINE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
/** HTML that goes on past empty lines, and where it ends. */
const HTML_LONG: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/^ {0,3}<(?:script|pre|style|textarea)(?:[\s>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
  [/^ {0,3}<!--/, /-->/],
  [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
  [/^ {0,3}<![A-Za-z]/, />/],
];
const HTML_BLOCK = /^ {0,3}<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[\s>]|\/>|$)/i;
const HTML_ALONE = /^ {0,3}(?:<[a-z][a-z0-9-]*(?:\s+[a-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[a-z][a-z0-9-]*\s*>)[ \t]*$/i;
/** "[label]: https://…", on one line. */
const DEFINITION = /^ {0,3}\[((?:[^[\]\\]|\\.)+)\]:[ \t]*(?:<[^<>]*>|[^\s<]\S*)(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*$/;
const NOTE = /^ {0,3}\[\^([^\s\]]+)\]:/;
/** A citation right after a closing fence ("```[S7]") closes it too (lib/citations fenceMarkers). */
const CITES = /^[ \t]*(\[S\d{1,6}(?:\s*[,;]\s*S\d{1,6})*\](?!\()(?:[ \t]*[,;]?[ \t]*\[S\d{1,6}(?:\s*[,;]\s*S\d{1,6})*\](?!\())*)[ \t]*$/;

/** Columns of space at the start of a line. */
function indentOf(line: string): number {
  let n = 0;
  for (const c of line) {
    if (c === " ") n++;
    else if (c === "\t") n += 4 - (n % 4);
    else break;
  }
  return n;
}

interface Marker {
  type: string;
  /** Where the item's text starts: what is indented this far belongs to it. */
  offset: number;
  empty: boolean;
  first: boolean;
}
function markerOf(line: string): Marker | null {
  const m = MARKER.exec(line);
  if (!m) return null;
  const indent = indentOf(line);
  if (indent > 3 || RULE.test(line)) return null;
  const width = m[2] ? 1 : m[3]!.length + 1;
  const gap = m[5]!;
  const empty = m[0].length === line.length;
  const spaces = gap.includes("\t") ? 0 : gap.length;
  return { type: m[2] ?? m[4]!, offset: indent + width + (empty || spaces > 4 ? 1 : spaces || 1), empty, first: !!m[2] || Number(m[3]) === 1 };
}

const fenceAt = (line: string) => {
  const m = FENCE.exec(line);
  return m && !(m[2]![0] === "`" && m[3]!.includes("`")) ? { indent: m[1]!.length, ch: m[2]![0]!, n: m[2]!.length, info: m[3]!.trim() } : null;
};
const closes = (line: string, f: { ch: string; n: number }) => {
  const m = FENCE.exec(line);
  return !!m && m[2]![0] === f.ch && m[2]!.length >= f.n && BLANK.test(m[3]!);
};

/** The line starts a new block even right under a paragraph. */
function interrupts(line: string): boolean {
  const c = line.trimStart()[0]!;
  if (!"#>`~<-*_+1".includes(c)) return false;
  if (HEADING.test(line) || QUOTE.test(line) || RULE.test(line) || fenceAt(line) || HTML_BLOCK.test(line) || HTML_LONG.some(([from]) => from.test(line))) return true;
  const m = markerOf(line);
  return !!m && !m.empty && m.first;
}

/** No display formula is still open at the end of `t`. */
const mathClosed = (t: string) => !(t.includes("$$") || t.includes("\\[")) || scanMath(t, false).hold === null;

// ---------------------------------------------------------------------------------------------------
// Tables

/** The cells of a row. */
export function cellsOf(row: string): string[] {
  const s = row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}
/** A cell without its Markdown, near enough to see whether it's a number. */
const plainCell = (c: string) => c.replace(/^(?:\$\$?(.*?)\$\$?|\\\((.*)\\\))$/, "$1$2").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\\([!-/:-@[-`{-~])/g, "$1").replace(/[*_`~]+(?=\S)|(?<=\S)[*_`~]+/g, "").trim();

// ---------------------------------------------------------------------------------------------------
// Very long paragraphs

const PAIR = /(?<![\p{L}\p{N}*_~])(\*{1,3}|_{1,3}|~~)(?![\s*_~])(?:[^*_~]*[^\s*_~])\1(?![\p{L}\p{N}*_~])/gu;
/** Whatever is open in this inline text is closed in it too, so what follows can't change it. */
export function inlineClosed(s: string): boolean {
  if (!/[*_~`[\]<$\\]/.test(s)) return true;
  if (/[$\\]/.test(s)) {
    const math = scanMath(s, false);
    if (math.hold !== null) return false;
    for (const f of [...math.spans].reverse()) s = `${s.slice(0, f.start)}x${s.slice(f.end)}`;
  }
  s = s.replace(/\\[!-/:-@[-`{-~]/g, "x");
  if (s.includes("$") || s.includes("\\")) return false;
  s = s.replace(/(?<!`)(`+)(?!`)[^\n]*?[^`]\1(?!`)/g, "x");
  if (s.includes("`") || /<[A-Za-z/!?]/.test(s)) return false;
  s = s.replace(/!?\[[^[\]]*\]\([^()\s]*\)/g, (m) => m.slice(1, m.indexOf("]"))).replace(/\[S\d{1,6}(?:\s*[,;]\s*S\d{1,6})*\]/g, "x");
  if (/[[\]]/.test(s)) return false;
  for (let i = 0; i < 3; i++) s = s.replace(PAIR, "x");
  // Left over: only marks that can't open or close anything ("snake_case", "a * b", "20~25").
  return !/[*_~]/.test(s.replace(/(?<=[\p{L}\p{N}])[_~*](?=[\p{L}\p{N}])/gu, "").replace(/(?<=\s)[*_~](?=\s)/g, ""));
}

/** Where a paragraph may be cut: before a word that starts a sentence. */
const SENTENCE = /[.!?:;,)] (?=\p{L})/gu;

class Wall {
  cuts: number[] = [];
  private last: number;
  private seen: number;
  constructor(readonly from: number) {
    this.last = this.seen = from;
  }
  read(text: string, to: number) {
    // What is looked at again: a space at the end that had no letter after it yet.
    SENTENCE.lastIndex = Math.max(this.last + PIECE_MIN, this.seen - 3);
    for (let m = SENTENCE.exec(text); m && m.index + 2 < to; m = SENTENCE.exec(text)) {
      const at = m.index + 2;
      if (at - this.last < PIECE_MIN || !inlineClosed(text.slice(this.last, at))) continue;
      this.cuts.push(at);
      this.last = at;
      SENTENCE.lastIndex = Math.max(SENTENCE.lastIndex, at + PIECE_MIN);
    }
    this.seen = to;
  }
}

// ---------------------------------------------------------------------------------------------------

interface State {
  /** The open part: its start, and its kind when it is one block. */
  start: number;
  part: PartKind;
  cuts: number;
  /** The open block. */
  block: number;
  kind: "none" | "para" | "list" | "quote" | "table" | "fence" | "html" | "indent" | "code" | "note";
  lines: number;
  /** The block is a paragraph (also when an empty line has ended it). */
  para: boolean;
  blank: boolean;
  /** A fence that is open: the block itself, or one inside a list or quote. */
  fence: { ch: string; n: number; indent: number } | null;
  htmlEnd: RegExp | null;
  /** List: the marker, the indent of the last item's text; whether that item has nothing in it yet. */
  marker: string;
  offset: number;
  empty: boolean;
  items: number;
  /** List: an empty line between items; one inside an item. */
  loose: boolean;
  gap: boolean;
  /** The last line was a paragraph's: a line under it may belong to it wherever it starts. Null: can't tell. */
  leaf: boolean | null;
  /** Quote: a list is open in it. */
  inList: boolean;
  /** Nothing odd so far: it may be cut. */
  ok: boolean;
  /** Don't look for an open formula again before the part is this long. */
  retry: number;
}

const fresh = (at: number): State => ({
  start: at, part: "md", cuts: 0, block: at, kind: "none", lines: 0, para: false, blank: true, fence: null, htmlEnd: null, marker: "", offset: 0, empty: false, items: 0,
  loose: false, gap: false, leaf: false, inList: false, ok: true, retry: 0,
});

export class Splitter {
  private text = "";
  /** Everything before this has been read for good (whole lines). */
  private pos = 0;
  private s = fresh(0);
  private parts: Part[] = [];
  private cuts: number[] = [];
  /** How many list items there are before each cut. */
  private counts = new Map<number, number>();
  private code: { lang: string; meta: string; body: number } = { lang: "", meta: "", body: 0 };
  private walls = new Map<number, Wall>();
  /** Of the open part, so its finished pieces stay the same objects. */
  private pieces = new Map<number, Piece>();
  private head = "";
  /** Table columns: true while everything in them is a number, null while they're empty. */
  private cols: Array<boolean | null> = [];
  private groups: Part[][] = [];
  /** Link definitions, by label; footnotes, by label (lib/footnotes). */
  private defs = new Map<string, string>();
  definitions: ReadonlyMap<string, string> = this.defs;

  /** The parts of the text, in groups. What hasn't changed since the last call is the same object. `grows`: it's being
   * written, so it can only have got longer. */
  update(text: string, grows = false): Part[][] {
    if (!(grows ? continues(text, this.text) : text.startsWith(this.text))) {
      this.walls.clear();
      if (text.length < this.pos || text.slice(0, this.pos) !== this.text.slice(0, this.pos)) this.reset();
    }
    this.text = text;
    for (let le = text.indexOf("\n", this.pos); le >= 0; le = text.indexOf("\n", this.pos)) {
      this.line(this.pos, le);
      this.pos = le + 1;
    }
    // The last line, which may still grow: read, and taken back afterwards.
    const kept = { s: { ...this.s }, parts: this.parts.length, cuts: this.cuts.slice(), code: this.code, head: this.head, cols: this.cols, defs: this.defs, pieces: this.pieces };
    if (this.pos < text.length) {
      this.cols = this.cols.slice();
      this.defs = new Map(this.defs);
      this.line(this.pos, text.length);
    }
    const open = this.last(text.length);
    const done = this.parts.length;
    const all = [...this.parts.slice(kept.parts), ...open];
    this.definitions = sameMap(this.definitions, this.defs) ? this.definitions : new Map(this.defs);
    this.parts.length = kept.parts;
    Object.assign(this, { s: kept.s, cuts: kept.cuts, code: kept.code, head: kept.head, cols: kept.cols, defs: kept.defs, pieces: done === kept.parts ? this.pieces : kept.pieces });
    // Full groups of finished parts stay; the rest is put together again.
    const full = Math.floor(kept.parts / GROUP);
    for (let g = this.groups.length; g < full; g++) this.groups.push(this.parts.slice(g * GROUP, (g + 1) * GROUP));
    const rest = [...this.parts.slice(full * GROUP), ...all];
    return rest.length ? [...this.groups, rest] : this.groups.slice();
  }

  private reset() {
    this.text = "";
    this.pos = 0;
    this.s = fresh(0);
    this.parts = [];
    this.cuts = [];
    this.groups = [];
    this.walls.clear();
    this.counts.clear();
    this.pieces = new Map();
    this.defs = new Map();
  }

  /** The open part, up to `end`: for a paragraph that got very long, what stands before it is a part of its own. */
  private last(end: number): Part[] {
    const s = this.s;
    if (end <= s.start) return [];
    if (s.part === "md" && end - s.start < 100 && !this.text.slice(s.start, end).trim()) return [];
    const wall = this.longParagraph(end);
    if (wall) {
      const before = s.block > s.start ? [this.make("md", s.start, s.block, [])] : [];
      return [...before, this.make("wall", s.block, end, wall.cuts)];
    }
    return [this.make(s.part, s.start, end, this.cuts)];
  }

  /** The open block when it's a paragraph that is to be cut. */
  private longParagraph(end: number): Wall | null {
    const s = this.s;
    if (!s.para || s.part !== "md" || !s.ok || end - s.block < WALL_MIN || (s.block > s.start && !mathClosed(this.text.slice(s.start, s.block)))) return null;
    let wall = this.walls.get(s.block);
    if (!wall) {
      if (this.walls.size >= 4) this.walls.delete(this.walls.keys().next().value!);
      this.walls.set(s.block, (wall = new Wall(s.block)));
    }
    wall.read(this.text, end);
    return wall.cuts.length ? wall : null;
  }

  private make(kind: PartKind, start: number, end: number, cuts: readonly number[]): Part {
    const s = this.s;
    const whole = kind === "wall" ? false : !s.ok || (kind === "list" && s.gap && !s.loose);
    const at = [start, ...(whole ? [] : cuts.filter((c) => c < end)), end];
    const pieces: Piece[] = [];
    for (let i = 0; i + 1 < at.length; i++) {
      const [from, to] = [at[i]!, at[i + 1]!];
      const old = this.pieces.get(from);
      const piece = old && old.end === to ? old : { start: from, end: to, text: this.text.slice(from, to), lead: kind === "table" && i > 0 ? this.head : "", items: (kind === "list" && this.counts.get(from)) || 0 };
      this.pieces.set(from, piece);
      pieces.push(piece);
    }
    const part: Part = { kind, start, end, pieces };
    if (kind === "code") {
      const closed = s.kind !== "code";
      const { lang, meta, body } = this.code;
      let to = end;
      if (closed) to = Math.max(body, this.text.lastIndexOf("\n", (this.text[end - 1] === "\n" ? end - 1 : end) - 1));
      part.code = { lang, meta, text: this.text.slice(Math.min(body, end), to), closed };
    }
    if (kind === "list") part.loose = s.loose;
    if (kind === "table") part.numeric = this.cols.map((c) => c === true);
    return part;
  }

  /** The open part ends at `end`. */
  private finish(end: number) {
    this.parts.push(...this.last(end));
    this.s.start = end;
    this.s.part = "md";
    this.s.retry = 0;
    this.cuts = [];
    this.pieces = new Map();
  }

  /** Only empty lines since the last part: they belong to none. */
  private nothing(to: number): boolean {
    const s = this.s;
    if (s.part !== "md" || (to > s.start && this.text.slice(s.start, to).trim())) return false;
    s.start = to;
    return true;
  }

  /** One line, [ls, le). */
  private line(ls: number, le: number) {
    const s = this.s;
    const line = this.text.slice(ls, le);
    const ended = Math.min(le + 1, this.text.length);

    if (s.kind === "code" || s.kind === "fence") {
      const cites = s.kind === "code" ? citesAfterFence(line, s.fence!) : 0;
      if (!cites && !closes(line, s.fence!)) return;
      s.kind = "none";
      s.fence = null;
      s.blank = true;
      if (s.part !== "code") return;
      if (!cites) return this.finish(ended);
      // "```[S7]": the block ends here, and the marker starts a paragraph.
      this.finish(ls + cites);
      Object.assign(s, { kind: "para", para: true, block: ls + cites, lines: 1, blank: false, ok: true });
      return;
    }
    if (s.kind === "html") {
      if (s.htmlEnd ? s.htmlEnd.test(line) : BLANK.test(line)) Object.assign(s, { kind: "none", blank: true, htmlEnd: null });
      return;
    }
    if (BLANK.test(line)) {
      if (s.kind === "para" || s.kind === "table" || s.kind === "quote") {
        // The part's kind stays: only the block is over.
        s.kind = "none";
      }
      if (s.kind === "list" && s.empty) s.ok = false;
      s.blank = true;
      return;
    }
    const indent = indentOf(line);
    if (s.kind === "list" && this.inList(line, indent, ls)) return;
    if (s.kind === "quote" && this.inQuote(line, ls)) return;
    if (s.kind === "note" && (indent >= 4 || (!s.blank && !NOTE.test(line) && !interrupts(line)))) return void (s.blank = false);
    if (s.kind === "table" && !interrupts(line)) return this.row(line, indent, ls);
    if (s.kind === "indent" && indent >= 4) return;
    if (s.kind === "para" && !NOTE.test(line)) {
      if (UNDERLINE.test(line)) {
        // The paragraph was a heading.
        Object.assign(s, { kind: "none", para: false, blank: false });
        return;
      }
      if (s.lines === 1 && this.table(line, ls)) return;
      if (!interrupts(line)) {
        s.lines++;
        if (line.includes("|") && TABLE_LINE.test(line)) s.ok = false;
        return;
      }
    }
    this.start(line, indent, ls);
  }

  /** A new block starts with this line. */
  private start(line: string, indent: number, ls: number) {
    const s = this.s;
    const fence = fenceAt(line);
    const mark = markerOf(line);
    const plainFence = !!fence && fence.indent === 0 && !/[\\&`\r]/.test(fence.info) && !/^math\b/.test(fence.info);
    const quote = QUOTE.test(line);
    const note = NOTE.exec(line);
    const alone = plainFence || !!mark || quote || !!note;
    const own = this.cutBefore(ls, alone);
    Object.assign(s, { block: ls, lines: 1, para: false, blank: false, ok: true, fence: null, loose: false, gap: false, empty: false, items: 0, leaf: false, inList: false });
    if (fence) {
      s.fence = fence;
      s.kind = "fence";
      if (own && plainFence) {
        s.kind = s.part = "code";
        const [lang = "", ...rest] = fence.info.split(/\s+/);
        this.code = { lang, meta: rest.length ? fence.info.slice(lang.length).trim() : "", body: Math.min(this.text.length, ls + line.length + 1) };
      }
    } else if (HEADING.test(line) || RULE.test(line)) s.kind = "none";
    else if (note) {
      s.kind = "note";
      if (own) s.part = "note";
      this.defs.set(`^${labelOf(note[1]!)}`, "");
    } else if (mark) {
      s.kind = "list";
      if (own) s.part = "list";
      this.item(line, mark);
    } else if (quote) {
      s.kind = "quote";
      if (own) s.part = "quote";
      s.blank = true;
      this.inQuote(line, ls);
    } else if (indent >= 4) s.kind = "indent";
    else {
      const long = HTML_LONG.find(([from]) => from.test(line));
      if (long) {
        if (!long[1].test(line.slice(line.indexOf("<") + 2))) Object.assign(s, { kind: "html", htmlEnd: long[1] });
        else s.kind = "none";
      } else if (HTML_BLOCK.test(line) || HTML_ALONE.test(line)) Object.assign(s, { kind: "html", htmlEnd: null });
      else {
        s.kind = "para";
        s.para = true;
        const def = DEFINITION.exec(line);
        if (def) {
          const label = labelOf(def[1]!);
          if (!this.defs.has(label)) this.defs.set(label, line.trim());
          s.para = false;
          s.kind = "none"; // the next line starts something new
        }
      }
    }
  }

  /** Ends the open part before `ls`, if it may and should. True when the new block can be a part of its own. */
  private cutBefore(ls: number, alone: boolean): boolean {
    const s = this.s;
    if (this.nothing(ls)) return true;
    if (s.part === "md" && !alone && ls - s.start < MD_MIN) return false;
    if (ls - s.start < s.retry) return false;
    if (!mathClosed(this.text.slice(s.start, ls))) {
      // A formula goes on past this line: everything stays together until it's closed.
      s.part = "md";
      s.retry = (ls - s.start) * 1.2;
      this.cuts = [];
      return false;
    }
    this.finish(ls);
    return true;
  }

  // ---- lists ----

  /** A new item. */
  private item(line: string, mark: Marker) {
    const s = this.s;
    s.marker = mark.type;
    s.offset = mark.offset;
    s.empty = mark.empty;
    s.items++;
    s.blank = false;
    s.fence = null;
    this.inside(line.replace(MARKER, ""), mark.offset);
  }

  /** What the last line of a list or quote leaves open. */
  private inside(text: string, indent: number) {
    const s = this.s;
    let t = text;
    let at = indent;
    if (s.fence) {
      if (closes(t.trimStart(), s.fence)) s.fence = null;
      else if (t.trim() && indentOf(t) + at < s.fence.indent) s.ok = false;
      s.leaf = false;
      return;
    }
    for (let m = MARKER.exec(t); m && !RULE.test(t); m = MARKER.exec(t)) {
      at += m[0].length;
      t = t.slice(m[0].length);
    }
    const lead = indentOf(t);
    t = t.trimStart();
    const f = fenceAt(t);
    if (f) s.fence = { ch: f.ch, n: f.n, indent: at + lead };
    s.leaf = !t || f || HEADING.test(t) || RULE.test(t) ? false : /^[|<>]/.test(t) || (lead >= 4 && !s.leaf) ? null : true;
  }

  /** True when the line belongs to the open list. */
  private inList(line: string, indent: number, ls: number): boolean {
    const s = this.s;
    if (indent >= s.offset) {
      if (s.blank && !s.fence) s.gap = true;
      s.blank = false;
      s.empty = false;
      this.inside(line, 0);
      return true;
    }
    const mark = markerOf(line);
    if (mark && mark.type === s.marker) {
      if (s.blank) {
        if (s.fence) s.ok = false; // the empty line was the fence's
        s.loose = true;
      }
      if (s.part === "list" && indent === 0 && ls - (this.cuts.at(-1) ?? s.start) >= PIECE_MIN && mathClosed(this.text.slice(this.cuts.at(-1) ?? s.start, ls))) {
        this.cuts.push(ls);
        this.counts.set(ls, s.items);
      }
      this.item(line, mark);
      return true;
    }
    if (s.blank || s.fence || mark || interrupts(line) || s.leaf === false) return false;
    if (s.leaf === null) s.ok = false;
    return true;
  }

  // ---- quotes ----

  private inQuote(line: string, ls: number): boolean {
    const s = this.s;
    if (!QUOTE.test(line)) {
      if (s.fence || markerOf(line) || interrupts(line) || s.leaf === false) return false;
      if (s.leaf === null) s.ok = false;
      return true;
    }
    const t = line.replace(QUOTE, "");
    if (!t.trim()) {
      s.blank = true;
      if (!s.fence) s.leaf = false;
      return true;
    }
    if (HTML_LONG.some(([from]) => from.test(t))) s.ok = false;
    const mark = markerOf(t);
    const from = this.cuts.at(-1) ?? s.start;
    // After an empty line, a new paragraph (or a list, when none is open).
    const starts = s.blank && !s.fence && indentOf(t) === 0 && !(mark && s.inList);
    if (starts) {
      if (s.part === "quote" && ls - from >= PIECE_MIN && mathClosed(this.text.slice(from, ls))) this.cuts.push(ls);
      s.inList = false;
    }
    if (mark) s.inList = true;
    s.blank = false;
    this.inside(t, 0);
    return true;
  }

  // ---- tables ----

  /** The line under a paragraph's first one makes the two a table's head. */
  private table(line: string, ls: number): boolean {
    const s = this.s;
    const head = this.text.slice(s.block, ls - 1);
    if (!/^\|/.test(head) || !/^\|/.test(line) || !TABLE_LINE.test(line)) return false;
    const cells = cellsOf(line);
    if (cellsOf(head).length !== cells.length) return false;
    const at = s.block;
    if (this.nothing(at) || mathClosed(this.text.slice(s.start, at))) {
      s.para = false;
      if (at > s.start) this.finish(at);
      s.part = "table";
      this.head = `${head}\n${line}\n`;
      this.cols = cells.map(() => null);
    }
    s.kind = "table";
    return true;
  }

  private row(line: string, indent: number, ls: number) {
    const s = this.s;
    if (s.part !== "table") return;
    const from = this.cuts.at(-1) ?? s.start;
    if (indent === 0 && line[0] === "|" && ls - from >= PIECE_MIN) this.cuts.push(ls);
    const cells = cellsOf(line);
    // A cell that is still being written says nothing yet: "$" is no number, but "$5" will be, and every change of a
    // column's kind draws all of the table again.
    if (ls + line.length === this.text.length && !/\|[ \t]*$/.test(line)) cells.pop();
    cells.forEach((c, k) => {
      const v = plainCell(c);
      if (k < this.cols.length && !NO_VALUE.test(v)) this.cols[k] = this.cols[k] !== false && isNumeric(v);
    });
  }
}

/** Where the markers start in a closing fence with citations after it, else 0. */
function citesAfterFence(line: string, f: { ch: string; n: number }): number {
  const m = FENCE.exec(line);
  if (!m || m[2]![0] !== f.ch || m[2]!.length < f.n) return 0;
  const c = CITES.exec(m[3]!);
  return c ? line.length - m[3]!.length + m[3]!.indexOf(c[1]!) : 0;
}

const sameMap = (a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>) => {
  if (a.size !== b.size) return false;
  for (const [k, v] of b) if (a.get(k) !== v) return false;
  return true;
};

/** A link label as Markdown compares them. */
export const labelOf = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase().toUpperCase();
