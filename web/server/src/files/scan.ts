// Looks through an uploaded file once, piece by piece: is it text, in which encoding, how many lines, how does it begin.

import { LineCounter, type LineIndex } from "./bytes.ts";

/** How much of its beginning is kept with a file's row. */
const HEAD = 24 * 1024;
export type Encoding = "utf-8" | "utf-16le" | "utf-16be" | "windows-1252";

export interface Scanned {
  /** Null: not text. */
  encoding: Encoding | null;
  /** Of text in UTF-8. */
  index: LineIndex | null;
  /** The first bytes. */
  first: Uint8Array;
  /** Lines end with a lone carriage return, as on very old Macs. */
  oldMac: boolean;
}

/** Control characters that no text has; tabs, line ends, form feeds and escape (colors in logs) are fine. */
const ODD = (c: number) => c < 32 && c !== 9 && c !== 10 && c !== 13 && c !== 12 && c !== 27 && c !== 8;

export class Scanner {
  private readonly lines = new LineCounter();
  private readonly utf8 = new TextDecoder("utf-8", { fatal: true });
  private isUtf8 = true;
  private first = new Uint8Array(0);
  private zeros = 0;
  private odd = 0;
  private returns = 0;
  private newlines = 0;
  private size = 0;

  add(piece: Uint8Array) {
    if (this.first.length < HEAD) this.first = Buffer.concat([this.first, piece.subarray(0, HEAD - this.first.length)]);
    this.size += piece.length;
    if (this.isUtf8) {
      try {
        this.utf8.decode(piece, { stream: true });
      } catch {
        this.isUtf8 = false;
      }
    }
    // A program shows itself soon; a text of 30 MB is looked through whole.
    if (!this.binary) {
      for (let i = 0; i < piece.length; i++) {
        const c = piece[i]!;
        if (c >= 32) continue;
        if (c === 0) this.zeros++;
        else if (c === 13) this.returns++;
        else if (c === 10) this.newlines++;
        else if (ODD(c)) this.odd++;
      }
      this.lines.add(piece);
    }
  }

  private get wide(): Encoding | null {
    const [a, b] = this.first;
    return a === 0xff && b === 0xfe ? "utf-16le" : a === 0xfe && b === 0xff ? "utf-16be" : null;
  }
  /** Clearly not text, as far as it has been seen. */
  private get binary(): boolean {
    return !this.wide && (this.zeros > 0 || this.odd > 8 + this.size / 200);
  }

  end(): Scanned {
    if (this.isUtf8) {
      try {
        this.utf8.decode();
      } catch {
        this.isUtf8 = false;
      }
    }
    const encoding: Encoding | null = this.wide ? this.wide : this.binary ? null : this.isUtf8 ? "utf-8" : "windows-1252";
    return { encoding, index: encoding === "utf-8" ? this.lines.index : null, first: this.first, oldMac: encoding === "utf-8" && this.newlines === 0 && this.returns > 0 };
  }
}
