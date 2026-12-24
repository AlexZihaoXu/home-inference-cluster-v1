// What `read` answers: whole lines from some line on, a part of a very long line, or bytes as hex and text. Each answer says
// what part it is and how to get the next one. (The words for lines are those of pi's read tool, MIT; see ../../NOTICE.)

import { type Bytes, decode, letterEnd, letterStart, type LineIndex, lineStart } from "./bytes.ts";
import { formatSize, int, READ_MAX_BYTES, READ_MAX_LINES } from "./lines.ts";

/** Of a line that is too long to be shown whole. */
export const LINE_PART = 20_000;
export const HEX_BYTES = 256;
/** Some 3,000 tokens. */
const HEX_MAX = 1024;
const STRINGS_MAX = 200;
const STRINGS_BYTES = 20_000;
const SHORTEST_STRING = 6;

export interface Part {
  text: string;
  /** What part it is and how to go on, for the model; "" when it's everything. */
  notice: string;
  /** What part it is, for people. */
  note: string;
  /** Where the next part starts; null at the end. */
  next: { offset: number; position?: number } | null;
}
export const said = (p: Pick<Part, "text" | "notice">): string => (p.notice ? `${p.text}\n\n${p.notice}` : p.text);

const whole = (v: unknown, least: number): number | undefined => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? Math.max(least, Math.floor(n)) : undefined;
};

/** Lines from `offset` (from 1), at most `limit`; with `position`, from that byte of the line on. */
export async function readText(b: Bytes, index: LineIndex, o: { offset?: unknown; limit?: unknown; position?: unknown } = {}): Promise<Part> {
  const total = index.lines;
  if (b.size === 0) return { text: "", notice: "", note: "Empty", next: null };
  const first = whole(o.offset, 1) ?? 1;
  const limit = whole(o.limit, 1);
  const position = whole(o.position, 0) ?? 0;
  if (first > total) throw new Error(`Offset ${first} is beyond end of file (${total} lines total)`);
  const start = await lineStart(b, index, first);
  if (position > 0) return linePart(b, index, first, start, position);

  const p = Buffer.from(await b.read(start, start + READ_MAX_BYTES + 1));
  const most = Math.min(limit ?? READ_MAX_LINES, READ_MAX_LINES);
  let [end, lines] = [-1, 0];
  for (let i = p.indexOf(10); i !== -1 && i <= READ_MAX_BYTES; i = p.indexOf(10, i + 1)) {
    end = i;
    if (++lines === most) break;
  }
  const last = first + lines - 1;
  const all = lines === most && last < total;
  // Up to the end of the file, with its last newline if it has one.
  if (!all && start + p.length >= b.size && p.length <= READ_MAX_BYTES) return { text: decode(p), notice: "", note: linesNote(first, total, total), next: null };
  if (lines === 0) return linePart(b, index, first, start, 0);
  const notice = all && limit !== undefined && limit <= READ_MAX_LINES
    ? `[${total - last} more lines in file. Use offset=${last + 1} to continue.]`
    : `[Showing lines ${first}-${last} of ${total}${all ? "" : ` (${formatSize(READ_MAX_BYTES)} limit)`}. Use offset=${last + 1} to continue.]`;
  return { text: decode(p.subarray(0, end)), notice, note: linesNote(first, last, total), next: { offset: last + 1 } };
}

const linesNote = (from: number, to: number, total: number) =>
  from === 1 && to >= total ? (total === 1 ? "1 line" : `All ${int(total)} lines`) : from === to ? `Line ${int(from)} of ${int(total)}` : `Lines ${int(from)} to ${int(to)} of ${int(total)}`;

async function linePart(b: Bytes, index: LineIndex, line: number, start: number, position: number): Promise<Part> {
  const after = line < index.lines ? await lineStart(b, index, line + 1) : b.size;
  const length = Math.max(0, after - start - (line < index.lines ? 1 : 0));
  if (position >= length) throw new Error(`Position ${position} is beyond the end of line ${line} (${length} bytes long).`);
  const p = await b.read(start + position, start + Math.min(length, position + LINE_PART + 4));
  const from = letterStart(p, 0);
  const to = p.length <= LINE_PART ? p.length : letterEnd(p, LINE_PART);
  const [a, z] = [position + from, position + to];
  const more = z < length;
  const nextLine = line < index.lines ? ` Use offset=${line + 1} for the next line.` : "";
  return {
    text: decode(p.subarray(from, to)),
    notice: `[Line ${line} of ${index.lines} is ${formatSize(length)} long. Showing its bytes ${a}-${z} of ${length}.${more ? ` Use offset=${line} and position=${z} to continue in it.` : " That is its end."}${nextLine}]`,
    note: `Line ${int(line)} of ${int(index.lines)}, bytes ${int(a)} to ${int(z)} of ${int(length)}`,
    next: more ? { offset: line, position: z } : line < index.lines ? { offset: line + 1 } : null,
  };
}

/** "4096-4607", "4096-" or 4096 → where to begin and end (not included). */
export function byteRange(raw: unknown, size: number, length: number): { from: number; to: number } {
  if (raw === undefined || raw === null || raw === "") return { from: 0, to: Math.min(size, length) };
  const m = /^\s*(\d{1,12})\s*(?:-\s*(\d{1,12})?)?\s*$/.exec(String(raw));
  if (!m) throw new Error('bytes must be a range such as "0-511".');
  const from = Number(m[1]);
  if (from >= size && size > 0) throw new Error(`Byte ${from} is beyond the end of the file (${size} bytes).`);
  const to = m[2] === undefined ? from + length : Number(m[2]) + 1;
  if (to <= from) throw new Error('bytes must be a range such as "0-511", from the smaller to the larger number.');
  return { from, to: Math.min(size, to) };
}

const dot = (c: number) => (c >= 32 && c < 127 ? String.fromCharCode(c) : ".");

/** Bytes as hex and text, 16 in a row, each row with the place of its first. */
export async function readHex(b: Bytes, raw?: unknown): Promise<Pick<Part, "text" | "notice" | "note">> {
  const { from, to: want } = byteRange(raw, b.size, HEX_BYTES);
  const to = Math.min(want, from + HEX_MAX);
  const p = await b.read(from, to);
  const rows: string[] = [];
  for (let i = 0; i < p.length; i += 16) {
    const r = [...p.subarray(i, i + 16)];
    rows.push(`${String(from + i).padStart(8, "0")}  ${r.map((c) => c.toString(16).padStart(2, "0")).join(" ").padEnd(47)}  ${r.map(dot).join("")}`);
  }
  const more = to < b.size ? ` Use bytes="${to}-${Math.min(b.size, to + (to - from)) - 1}" to continue.` : "";
  return { text: rows.join("\n"), notice: `[Bytes ${from}-${Math.max(from, to - 1)} of ${b.size}, as hex and text.${more}]`, note: `Hex, bytes ${int(from)} to ${int(to)} of ${int(b.size)}` };
}

/** The readable words in a binary file, each with its place. */
export async function readStrings(b: Bytes, raw?: unknown): Promise<Pick<Part, "text" | "notice" | "note">> {
  const { from, to } = byteRange(raw, b.size, b.size);
  const found: string[] = [];
  let [size, run, begun] = [0, "", 0];
  let at = from;
  let full = false;
  const end = () => {
    if (run.length >= SHORTEST_STRING) {
      const line = `${begun}  ${run}`;
      found.push(line);
      size += line.length + 1;
      full = found.length >= STRINGS_MAX || size >= STRINGS_BYTES;
    }
    run = "";
  };
  while (at < to && !full) {
    const p = await b.read(at, Math.min(to, at + 256 * 1024));
    if (!p.length) break;
    let i = 0;
    for (; i < p.length && !full; i++) {
      const c = p[i]!;
      if ((c >= 32 && c < 127) || c === 9) {
        if (!run) begun = at + i;
        run += c === 9 ? " " : String.fromCharCode(c);
        if (run.length >= 500) end();
      } else if (run) end();
    }
    at += i;
    await new Promise((go) => setTimeout(go, 0)); // others get their turn
  }
  if (!full) end();
  const more = full && at < to ? ` Use bytes="${at}-" to continue.` : "";
  return { text: found.join("\n") || "(no readable text)", notice: `[Readable text of at least ${SHORTEST_STRING} letters, each with its byte, from bytes ${from}-${Math.max(from, at - 1)} of ${b.size}.${more}]`, note: `Readable text, bytes ${int(from)} to ${int(at)} of ${int(b.size)}` };
}
