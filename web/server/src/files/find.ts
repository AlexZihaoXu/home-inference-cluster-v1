// Finding words in files, line by line. It runs in a process of its own (../uploads/find-process.ts), since a pattern can be
// slow without end, and nothing can stop one from outside but ending its process.

import { columnName } from "./parts.ts";

export const MODES = ["text", "pattern", "hex"] as const;
export type Mode = (typeof MODES)[number];
export interface Query { query: string; mode: Mode; skip: number; most: number }
export interface Hit {
  path: string;
  /** In a text: the line, from 1. */
  line?: number;
  /** In a very long line: the byte of the line where it is. In a binary file: the byte of the file. */
  position?: number;
  /** In a document: "page 12", "Sales!C14". */
  place?: string;
  text: string;
}
/** Where the parts of a document begin, to name the place of a hit. */
export interface Places { unit: string; parts: Array<{ name: string; line: number }> }
export interface Found {
  hits: Hit[];
  /** All of them, also those that aren't in `hits`. */
  total: number;
  /** Files that have any. */
  files: number;
}

/** Around a hit, in letters. */
const BEFORE = 80;
const AFTER = 160;
/** A line up to this long is one hit, however often the words are in it; a longer one has a hit for each place. */
const LONG = 1000;

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Throws with a text for the model. */
export function patternOf(q: Pick<Query, "query" | "mode">): RegExp {
  if (q.mode !== "pattern") return new RegExp(escaped(q.query), "giu");
  for (const flags of ["giu", "gi"]) {
    try {
      return new RegExp(q.query, flags);
    } catch (err) {
      if (flags === "gi") throw new Error(`The pattern doesn't work: ${(err as Error).message}`);
    }
  }
  throw new Error("The pattern doesn't work.");
}

export function hexBytes(query: string): Uint8Array {
  const s = query.replace(/0x|[\s,]/gi, "");
  if (!s || s.length % 2 || !/^[0-9a-f]+$/i.test(s)) throw new Error('With mode "hex" the query is bytes such as "4d 5a 90".');
  return Uint8Array.from(s.match(/../g)!, (b) => parseInt(b, 16));
}

/** The hits so far, over all files. */
export class Finder {
  readonly found: Found = { hits: [], total: 0, files: 0 };
  constructor(private readonly q: Query) {}

  private add(h: Hit) {
    if (++this.found.total > this.q.skip && this.found.hits.length < this.q.most) this.found.hits.push(h);
  }
  private file(run: () => void) {
    const before = this.found.total;
    run();
    if (this.found.total > before) this.found.files++;
  }

  text(path: string, text: string, places?: Places) {
    const re = patternOf(this.q);
    this.file(() => {
      let line = 0;
      let part = 0;
      for (let from = 0; from <= text.length; ) {
        let to = text.indexOf("\n", from);
        if (to === -1) to = text.length;
        line++;
        while (places && places.parts[part + 1] && places.parts[part + 1]!.line <= line) part++;
        if (to > from || from === 0) {
          const s = text.slice(from, to).replace(/\r$/, "");
          if (!places) this.line(path, line, s, re);
          else if (places.unit === "sheet") this.cells(path, places.parts[part]!, line, s, re);
          else this.line(path, line - places.parts[part]!.line + 1, s, re, places.unit === "document" ? undefined : `${places.unit} ${part + 1}${places.unit === "page" || places.parts[part]!.name === String(part + 1) ? "" : ` (${places.parts[part]!.name})`}`);
        }
        from = to + 1;
      }
    });
  }

  /** A row of a sheet: each cell that has it. */
  private cells(path: string, sheet: { name: string; line: number }, line: number, s: string, re: RegExp) {
    re.lastIndex = 0;
    if (!re.test(s)) return;
    s.split("\t").forEach((cell, i) => {
      re.lastIndex = 0;
      const m = re.exec(cell);
      if (m) this.add({ path, place: `${sheet.name}!${columnName(i)}${line - sheet.line + 1}`, text: around(cell, m.index, m[0].length) });
    });
  }

  private line(path: string, line: number, s: string, re: RegExp, place?: string) {
    re.lastIndex = 0;
    let m = re.exec(s);
    if (!m) return;
    if (s.length <= LONG) return this.add({ path, line, ...(place ? { place } : {}), text: around(s, m.index, m[0].length) });
    let [counted, bytes, shown] = [0, 0, -1];
    for (; m; m = re.exec(s)) {
      if (m[0] === "") re.lastIndex++;
      if (m.index < shown) continue; // in the text of the hit before
      shown = m.index + m[0].length + AFTER;
      bytes += Buffer.byteLength(s.slice(counted, m.index), "utf-8");
      counted = m.index;
      this.add({ path, line, position: bytes, ...(place ? { place } : {}), text: around(s, m.index, m[0].length) });
    }
  }

  binary(path: string, b: Buffer) {
    this.file(() => {
      const show = (at: number, length: number) => this.add({ path, position: at, text: printable(b.subarray(Math.max(0, at - 32), at + Math.min(length, 64) + 48)) });
      if (this.q.mode === "hex") {
        const want = hexBytes(this.q.query);
        for (let i = b.indexOf(want); i !== -1; i = b.indexOf(want, i + want.length)) show(i, want.length);
        return;
      }
      // One letter for each byte; the words as the bytes they are in UTF-8.
      const q = this.q.mode === "text" ? { ...this.q, query: Buffer.from(this.q.query, "utf-8").toString("latin1") } : this.q;
      const re = patternOf(q);
      const s = b.toString("latin1");
      for (let m = re.exec(s); m; m = re.exec(s)) {
        if (m[0] === "") re.lastIndex++;
        show(m.index, m[0].length);
      }
    });
  }
}

const printable = (b: Buffer) => b.toString("latin1").replace(/[^\x20-\x7e]/g, ".");

function around(s: string, at: number, length: number): string {
  if (s.length <= BEFORE + AFTER) return s;
  const from = Math.max(0, at - BEFORE);
  const to = Math.min(s.length, at + Math.min(length, AFTER) + AFTER);
  return `${from > 0 ? "…" : ""}${s.slice(from, to).toWellFormed().replace(/^\uFFFD|\uFFFD$/g, "")}${to < s.length ? "…" : ""}`;
}
