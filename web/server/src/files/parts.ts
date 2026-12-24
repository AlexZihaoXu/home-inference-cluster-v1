// Files that come in parts: pages of a PDF, sheets of a workbook, slides, chapters, files in a zip. Their text is one long
// text (../uploads/documents.ts says how), and this says where each part is and reads some of it.

import { type Bytes, type LineIndex, lineStart } from "./bytes.ts";
import { int, READ_MAX_BYTES, READ_MAX_LINES } from "./lines.ts";
import { type Part, readText } from "./reading.ts";

export type Unit = "page" | "sheet" | "slide" | "chapter" | "file" | "document";
export interface PartPlace {
  name: string;
  /** Where it starts in the text: the byte, and the line (from 1). */
  at: number;
  line: number;
  /** Of a sheet: its cells in a row, at most. */
  columns?: number;
}
/** What `read` and `search` know of a document. */
export interface Parted { unit: Unit; parts: PartPlace[] }

const MANY: Record<Unit, string> = { page: "pages", sheet: "sheets", slide: "slides", chapter: "chapters", file: "files", document: "parts" };
export const unitName = (unit: Unit, n: number) => (n === 1 ? (unit === "document" ? "part" : unit) : MANY[unit]);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One part as a text of its own. */
export function partText(b: Bytes, index: LineIndex, d: Parted, n: number): { bytes: Bytes; index: LineIndex } {
  const p = d.parts[n]!;
  const next = d.parts[n + 1];
  // (Before the next part comes the newline that ends this one.)
  const end = next ? next.at - 1 : b.size;
  const size = Math.max(0, end - p.at);
  const lines = size === 0 ? 0 : (next ? next.line : index.lines + 1) - p.line;
  const marks: Array<[number, number]> = [[0, 0]];
  for (const [at, newlines] of index.marks) if (at > p.at && at < end) marks.push([at - p.at, newlines - (p.line - 1)]);
  return { bytes: { size, read: (from, to) => b.read(p.at + from, p.at + Math.min(size, to)) }, index: { lines, marks } };
}

/** "12-15", "3", "4-" → from and to, counted from 1. */
export function pageRange(raw: unknown, count: number, most = Infinity, unit: Unit = "page"): { from: number; to: number } {
  const m = /^\s*(\d{1,6})\s*(?:(?:-|to|–)\s*(\d{1,6})?)?\s*$/.exec(String(raw));
  const named = MANY[unit];
  if (!m) throw new Error(`pages must be a number or a range such as "12-15".`);
  const from = Number(m[1]);
  const to = m[2] !== undefined ? Number(m[2]) : /[-–]|to/.test(String(raw)) ? count : from;
  if (from < 1 || from > count) throw new Error(`There is no ${unit} ${from}: it has ${count} ${unitName(unit, count)}.`);
  if (to < from) throw new Error(`${cap(named)} go from the smaller to the larger number, such as "12-15".`);
  return { from, to: Math.min(to, count, from + most - 1) };
}

/** Pages, slides, … from `from` (counted from 1), as many as fit in an answer. `offset`: a line in the first of them. */
export async function readParts(b: Bytes, index: LineIndex, d: Parted, from: number, to: number, offset?: unknown): Promise<Part & { nextPart: { part: number; offset?: number } | null }> {
  const total = d.parts.length;
  const pieces: string[] = [];
  let [bytes, lines, last] = [0, 0, from];
  for (let n = from; n <= to; n++) {
    const p = partText(b, index, d, n - 1);
    const name = d.parts[n - 1]!.name;
    const head = `--- ${cap(d.unit)} ${n}${name && name !== String(n) ? `: ${name}` : ""} ---`;
    if (n > from && (bytes + p.bytes.size > READ_MAX_BYTES || lines + p.index.lines > READ_MAX_LINES)) break;
    last = n;
    if (p.bytes.size === 0) {
      pieces.push(`${head}\n(no text${d.unit === "page" ? "; it may be a picture: view shows it" : ""})`);
      continue;
    }
    const r = await readText(p.bytes, p.index, n === from ? { offset } : {});
    pieces.push(`${head}\n${r.text}`);
    bytes += p.bytes.size;
    lines += p.index.lines;
    if (r.next) {
      // One that is longer than an answer: it goes on by its own lines.
      const at = r.next.offset;
      return {
        text: pieces.join("\n\n"), notice: `[${cap(d.unit)} ${n} of ${total} is longer than one answer: this is up to line ${at - (r.next.position ? 0 : 1)} of its ${p.index.lines}. Use pages="${n}" and offset=${at} to continue.]`,
        note: `${cap(d.unit)} ${int(n)} of ${int(total)}, ${r.note.charAt(0).toLowerCase()}${r.note.slice(1)}`, next: r.next, nextPart: { part: n, offset: at },
      };
    }
  }
  const all = from === 1 && last === total;
  const which = from === last ? `${cap(d.unit)} ${from} of ${total}` : `${cap(MANY[d.unit])} ${from}-${last} of ${total}`;
  const step = last - from + 1;
  return {
    text: pieces.join("\n\n"),
    notice: all ? "" : `[${which}.${last < total ? ` Use pages="${last + 1}${step > 1 ? `-${Math.min(total, last + step)}` : ""}" to continue.` : ""}]`,
    note: all ? (total === 1 ? `1 ${d.unit}` : `All ${int(total)} ${MANY[d.unit]}`) : from === last ? `${cap(d.unit)} ${int(from)} of ${int(total)}` : `${cap(MANY[d.unit])} ${int(from)} to ${int(last)} of ${int(total)}`,
    next: null, nextPart: last < total ? { part: last + 1 } : null,
  };
}

// ---- sheets ----

/** 0 → "A", 27 → "AB". */
export function columnName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
const columnNumber = (s: string) => [...s.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export interface CellRange { sheet: number; fromRow: number; toRow: number; fromColumn: number; toColumn: number }

/** "Sales!A1:F200", "Sales", "A1:F200" (of the first sheet), "Sales!A:C", "Sales!5:9". */
export function cellRange(raw: unknown, d: Parted, rows: (sheet: number) => number): CellRange {
  const text = String(raw ?? "").trim().slice(0, 300);
  const bang = text.lastIndexOf("!");
  const bare = (s: string) => s.replace(/^'(.*)'$/s, "$1").replaceAll("''", "'").toLowerCase();
  const find = (name: string) => d.parts.findIndex((p) => p.name.toLowerCase() === bare(name));
  let sheet = 0;
  let cells = text;
  if (bang !== -1) {
    sheet = find(text.slice(0, bang));
    cells = text.slice(bang + 1);
  } else if (text && find(text) !== -1) {
    sheet = find(text);
    cells = "";
  }
  if (sheet === -1) throw new Error(`There is no sheet ${JSON.stringify(text.slice(0, bang))}. Sheets: ${sheetNames(d)}.`);
  const m = /^\$?([a-z]{1,3})?\$?(\d{1,7})?(?::\$?([a-z]{1,3})?\$?(\d{1,7})?)?$/i.exec(cells);
  if (!m) throw new Error(`range must be a sheet and cells such as "${d.parts[0]?.name ?? "Sheet1"}!A1:F200". Sheets: ${sheetNames(d)}.`);
  const [, c1, r1, c2, r2] = m;
  const one = !cells.includes(":");
  const range = {
    sheet, fromRow: r1 ? Math.max(1, Number(r1)) : 1, toRow: r2 ? Number(r2) : one && r1 ? Number(r1) : Infinity,
    fromColumn: c1 ? columnNumber(c1) : 0, toColumn: c2 ? columnNumber(c2) : one && c1 ? columnNumber(c1) : Infinity,
  };
  const count = rows(sheet);
  if (range.fromRow > Math.max(1, count)) throw new Error(`${d.parts[sheet]!.name} has only ${count} rows.`);
  if (range.toRow < range.fromRow || range.toColumn < range.fromColumn) throw new Error('A range goes from the upper left to the lower right cell, such as "A1:F200".');
  return { ...range, toRow: Math.min(range.toRow, Math.max(1, count)) };
}
export const sheetNames = (d: Parted) => `${d.parts.slice(0, 30).map((p) => p.name).join(", ")}${d.parts.length > 30 ? ", …" : ""}`;

/** A cell in an answer: longer ones are cut. */
const CELL = 1000;

/** Cells as rows with their number, under the letters of the columns. */
export async function readCells(b: Bytes, index: LineIndex, d: Parted, r: CellRange): Promise<Part> {
  const { bytes, index: lines } = partText(b, index, d, r.sheet);
  const p = d.parts[r.sheet]!;
  const columns = Math.max(1, p.columns ?? 1);
  const toColumn = Math.min(r.toColumn, columns - 1);
  const name = /^[\p{L}\p{N}_]+$/u.test(p.name) ? p.name : `'${p.name.replaceAll("'", "''")}'`;
  if (r.fromColumn >= columns || bytes.size === 0) return { text: "(empty)", notice: `[${name} has ${lines.lines} rows and ${bytes.size ? columns : 0} columns.]`, note: "Empty cells", next: null };
  const out = [`\t${Array.from({ length: toColumn - r.fromColumn + 1 }, (_, i) => columnName(r.fromColumn + i)).join("\t")}`];
  let size = out[0]!.length;
  let at = await lineStart(bytes, lines, r.fromRow);
  let [row, held] = [r.fromRow, ""];
  const reader = new TextDecoder("utf-8", { ignoreBOM: true });
  const add = (line: string) => {
    const cells = line.split("\t").slice(r.fromColumn, toColumn + 1).map((c) => (c.length > CELL ? `${c.slice(0, CELL)}…` : c));
    const text = `${row}\t${cells.join("\t")}`.trimEnd();
    if (out.length > 1 && (size + text.length > READ_MAX_BYTES || out.length > READ_MAX_LINES)) return false;
    out.push(text);
    size += Buffer.byteLength(text, "utf-8") + 1;
    row++;
    return true;
  };
  reading: while (row <= r.toRow) {
    const piece = await bytes.read(at, at + 128 * 1024);
    at += piece.length;
    const end = at >= bytes.size || piece.length === 0;
    const parts = (held + reader.decode(piece, { stream: !end })).split("\n");
    held = end ? "" : parts.pop()!;
    for (const line of parts) if (row > r.toRow || !add(line)) break reading;
    if (end) break;
  }
  const last = Math.max(r.fromRow, row - 1);
  const cells = (from: number, to: number) => `${columnName(r.fromColumn)}${from}:${columnName(toColumn)}${to}`;
  const more = last < r.toRow;
  const whole = r.fromRow === 1 && last >= lines.lines && r.fromColumn === 0 && toColumn === columns - 1;
  return {
    text: out.join("\n"),
    notice: whole ? "" : `[${name}!${cells(r.fromRow, last)} of ${lines.lines} rows and ${columns} columns.${last < lines.lines ? ` Use range="${name}!${cells(last + 1, more ? r.toRow : Math.min(lines.lines, last + (last - r.fromRow + 1)))}" to continue.` : ""}]`,
    note: whole ? `All of ${p.name}, ${int(lines.lines)} rows` : `${p.name}, rows ${int(r.fromRow)} to ${int(last)} of ${int(lines.lines)}`,
    next: last < lines.lines ? { offset: last + 1 } : null,
  };
}

/** "Sales (5,000 rows, 6 columns), Notes (12 rows, 2 columns)" */
export function sheetList(index: LineIndex, d: Parted): string {
  const rows = (i: number) => (d.parts[i]!.columns ? Math.max(0, (d.parts[i + 1]?.line ?? index.lines + 1) - d.parts[i]!.line) : 0);
  return `${d.parts.slice(0, 12).map((p, i) => `${p.name} (${int(rows(i))} rows, ${p.columns ?? 0} columns)`).join(", ")}${d.parts.length > 12 ? ", …" : ""}`;
}
