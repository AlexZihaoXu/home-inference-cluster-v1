// Any file of a chat, read by ranges: a text from the database, or what someone uploaded (up to 30 MB). Reading, searching and
// the preview all go through here, so nothing holds a whole large file, and another tool can be given files the same way.

export interface Bytes {
  size: number;
  /** From `from` up to `to` (not included), cut at the end. */
  read(from: number, to: number): Promise<Uint8Array>;
}

export function bytesOf(text: string): Bytes {
  const all = Buffer.from(text, "utf-8");
  return { size: all.length, read: async (from, to) => all.subarray(Math.max(0, from), Math.max(0, to)) };
}

/** Where lines are: how many newlines come before some places, so that line 300,000 is found without reading from the start. */
export interface LineIndex {
  /** As an editor counts them: a last newline doesn't start another. */
  lines: number;
  /** Byte, and the newlines before it. The first is [0, 0]. */
  marks: Array<[number, number]>;
}
const MARK = 64 * 1024;
const NEWLINE = 10;

/** Makes a LineIndex from pieces as they come. */
export class LineCounter {
  private readonly marks: Array<[number, number]> = [[0, 0]];
  private newlines = 0;
  private at = 0;
  private last = -1;

  add(piece: Uint8Array) {
    const p = Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength);
    for (let from = 0; from < p.length; from += MARK) {
      const part = p.subarray(from, from + MARK);
      for (let i = part.indexOf(NEWLINE); i !== -1; i = part.indexOf(NEWLINE, i + 1)) this.newlines++;
      this.at += part.length;
      if (this.at - this.marks.at(-1)![0] >= MARK) this.marks.push([this.at, this.newlines]);
    }
    if (p.length) this.last = p[p.length - 1]!;
  }

  get index(): LineIndex {
    return { lines: this.at === 0 ? 0 : this.newlines + (this.last === NEWLINE ? 0 : 1), marks: this.marks };
  }
}

export function lineIndexOf(text: string): LineIndex {
  const c = new LineCounter();
  c.add(Buffer.from(text, "utf-8"));
  return c.index;
}

/** The byte where a line (from 1) starts; the size when there is no such line. */
export async function lineStart(b: Bytes, index: LineIndex, line: number): Promise<number> {
  let left = line - 1;
  if (left <= 0) return 0;
  let [lo, hi] = [0, index.marks.length - 1];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (index.marks[mid]![1] < left) lo = mid;
    else hi = mid - 1;
  }
  let [at, before] = index.marks[lo]!;
  left -= before;
  while (at < b.size) {
    const p = Buffer.from(await b.read(at, at + MARK));
    for (let i = p.indexOf(NEWLINE); i !== -1; i = p.indexOf(NEWLINE, i + 1)) if (--left === 0) return at + i + 1;
    if (!p.length) break;
    at += p.length;
  }
  return b.size;
}

/** The first place from `i` on where a UTF-8 letter begins. */
export function letterStart(p: Uint8Array, i: number): number {
  while (i < p.length && (p[i]! & 0xc0) === 0x80) i++;
  return i;
}
/** The last place up to `i` where one ends. */
export function letterEnd(p: Uint8Array, i: number): number {
  if (i >= p.length) return p.length;
  while (i > 0 && (p[i]! & 0xc0) === 0x80) i--;
  return i;
}

export const decode = (p: Uint8Array): string => new TextDecoder("utf-8", { ignoreBOM: true }).decode(p);
