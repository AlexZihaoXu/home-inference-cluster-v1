// The one place where a file that isn't text gets read: PDF, Word, Excel, slides, e-books, zip (INF-19). The server itself
// never opens one; whoever implements this does it somewhere closed off. All that comes back is checked in uploads.ts as if a
// stranger had sent it: counts, sizes, names, text, and pictures by their bytes.

import type { Unit } from "../files/parts.ts";
import type { Area } from "../files/tools.ts";
export type { Area };

/** The file as it came. */
export interface Source {
  /** Up to 30 MB. On the disk: stream it, don't hold it. */
  bytes: Blob;
  /** Its name on the person's computer, cleaned. Only a hint. */
  name: string;
  /** What its first bytes say (files/kind.ts): "PDF", "Word document", "Zip archive", "Binary file". Three kinds are text inside
   * and only come here to be read better: "Text document" (rtf), "Notebook" (ipynb), "Mail" (eml); with null they stay plain text. */
  label: string;
  /** Whose it is, so that one person's many files don't keep the others waiting. Not told to anything outside the app. */
  person?: string;
}

export interface DocumentPart {
  /** A page's number, a sheet's or slide's name, a chapter's title, a path in a zip. */
  name: string;
  /**
   * Its text, with "\n" between lines. "" for a scanned page. Of a sheet: line n is row n, from row 1 (an empty line for an
   * empty row), with a tab between the cells, from column A; tabs and line ends in a cell are spaces; a cell with a formula is
   * "value {=SUM(A1:A3)}".
   */
  text: string;
}

export interface DocumentText {
  /** Better than the source's, if the bytes tell: "Word document". */
  label?: string;
  /** What the parts are. A document without pages of its own (Word, rtf) is one part. */
  unit: Unit;
  parts: DocumentPart[];
  /** What `pictures` can show, counted from 1: pages as they look, slides, or only the pictures inside. Null: nothing. */
  looks: { kind: "page" | "slide" | "picture"; count: number } | null;
  /** For people who want to know: "Read with pdftotext 25.03 in 0.4 s". */
  how: string;
  /** What isn't in the text, or what helps, in one plain sentence each: "Macros are left out.", "Save it as PDF to see it exactly as it looks." */
  notes: string[];
}

export interface Look { number: number; mime: "image/png" | "image/jpeg"; bytes: Uint8Array }

/** It can't be read, in plain words for the person and the model: "This PDF is locked with a password." */
export class Unreadable extends Error {}
/** The same, but only for now: it's tried again later (Uploads.readAgain). */
export class NotNow extends Unreadable {}

export interface Documents {
  /** Called once, while the upload waits for the answer (at most 60 s, then `signal` aborts). Null: not a kind it knows, so the
   * file stays a binary one. Throws Unreadable: the file is kept, and the words are shown with it. */
  read(source: Source, signal: AbortSignal): Promise<DocumentText | null>;
  /** The numbers of `looks`, at most 4 at a time, in their order. Without `area` a page is at most 1240 px on its longer side,
   * with it that part is at most 1540 px. Also asked for an uploaded PNG or JPEG (label "PNG picture", "JPEG picture"; number 1,
   * always with an area). Each is kept afterwards, so it's asked for once. Throws Unreadable. */
  pictures(source: Source, numbers: number[], area: Area | null, signal: AbortSignal): Promise<Look[]>;
}

/** Until there is something that reads them. */
export const noDocuments: Documents = {
  read: async (source) => {
    if (/pdf|document|workbook|spreadsheet|slides|e-book|zip/i.test(source.label)) throw new NotNow(`Files of this kind (${source.label}) can't be read yet, only kept.`);
    return null;
  },
  pictures: async () => {
    throw new Unreadable("Files of this kind can't be shown as pictures yet.");
  },
};
