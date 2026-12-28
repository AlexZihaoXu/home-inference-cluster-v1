// What kind of file something is: by its first bytes, never by its name alone. A name only says what a text is for.

/** How a file can be read: as text, as a document that something else has read (../uploads/documents.ts), as a picture, or
 * only as bytes. */
export type Way = "text" | "document" | "picture" | "binary";

const at = (b: Uint8Array, place: number, magic: string | number[]) =>
  (typeof magic === "string" ? [...magic].map((c) => c.charCodeAt(0)) : magic).every((c, i) => b[place + i] === c);

/** Formats that begin with bytes of their own. In this order. */
const MAGIC: Array<[label: string, place: number, magic: string | number[]]> = [
  ["PNG picture", 0, [0x89, 0x50, 0x4e, 0x47]], ["JPEG picture", 0, [0xff, 0xd8, 0xff]], ["GIF picture", 0, "GIF8"], ["BMP picture", 0, "BM"],
  ["TIFF picture", 0, [0x49, 0x49, 0x2a, 0]], ["TIFF picture", 0, [0x4d, 0x4d, 0, 0x2a]], ["Icon", 0, [0, 0, 1, 0]], ["Photoshop file", 0, "8BPS"],
  ["PDF", 0, "%PDF-"], ["Old Office document", 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]],
  ["7z archive", 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]], ["RAR archive", 0, "Rar!\x1a\x07"], ["gzip file", 0, [0x1f, 0x8b]], ["xz file", 0, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0]],
  ["bzip2 file", 0, "BZh"], ["Zstandard file", 0, [0x28, 0xb5, 0x2f, 0xfd]], ["tar archive", 257, "ustar"],
  ["Linux program", 0, [0x7f, 0x45, 0x4c, 0x46]], ["Mac program", 0, [0xcf, 0xfa, 0xed, 0xfe]], ["Mac program", 0, [0xca, 0xfe, 0xba, 0xbe]], ["WebAssembly", 0, [0, 0x61, 0x73, 0x6d]],
  ["SQLite database", 0, "SQLite format 3\0"], ["Parquet table", 0, "PAR1"], ["GGUF model", 0, "GGUF"],
  ["Audio", 0, "ID3"], ["Audio", 0, "fLaC"], ["MIDI", 0, "MThd"], ["Audio or video", 0, "OggS"], ["Video", 0, [0x1a, 0x45, 0xdf, 0xa3]],
  ["Font", 0, "wOFF"], ["Font", 0, "wOF2"], ["Font", 0, "OTTO"], ["Font", 0, [0, 1, 0, 0, 0]],
];

/** The kind of a file that isn't text. */
export function binaryLabel(b: Uint8Array, name: string): string {
  if (at(b, 0, "RIFF")) return at(b, 8, "WEBP") ? "WebP picture" : at(b, 8, "WAVE") ? "Audio" : at(b, 8, "AVI ") ? "Video" : "Binary file";
  if (at(b, 4, "ftyp")) return at(b, 8, "hei") || at(b, 8, "mif1") ? "HEIC picture" : at(b, 8, "avif") ? "AVIF picture" : at(b, 8, "M4A") ? "Audio" : "Video";
  if (at(b, 0, "MZ")) return "Windows program";
  if (at(b, 0, "PK\x03\x04") || at(b, 0, "PK\x05\x06")) return of(ZIPS, extOf(name)) ?? "Zip archive";
  return MAGIC.find(([, place, magic]) => at(b, place, magic))?.[0] ?? (shownType(b)?.startsWith("audio/") ? "Audio" : "Binary file");
}
/** What a browser may be able to play. (remote/pi/hic-core/src/browse.ts has the same, for files that never come here as a whole.) */
const MEDIA: ReadonlySet<string> = new Set(["video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/ogg", "audio/mp4", "audio/mpeg", "audio/aac", "audio/ogg", "audio/flac", "audio/wav"]);
export const isMedia = (type: string) => MEDIA.has(type);
/** What a browser shows or plays, by its first 64 bytes; null: something else, which is only for saving. */
export function shownType(b: Uint8Array): string | null {
  const has = (word: string) => String.fromCharCode(...b.subarray(0, 64)).includes(word);
  if (at(b, 0, [0x89, 0x50, 0x4e, 0x47])) return "image/png";
  if (at(b, 0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at(b, 0, "GIF8")) return "image/gif";
  if (at(b, 0, "RIFF")) return at(b, 8, "WEBP") ? "image/webp" : at(b, 8, "WAVE") ? "audio/wav" : null;
  if (at(b, 4, "ftyp")) {
    if (at(b, 8, "avi")) return "image/avif";
    if (at(b, 8, "hei") || at(b, 8, "mif1") || at(b, 8, "msf1") || at(b, 8, "crx ")) return null;
    return at(b, 8, "M4A") || at(b, 8, "M4B") ? "audio/mp4" : at(b, 8, "qt  ") ? "video/quicktime" : "video/mp4";
  }
  if (at(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) return has("webm") ? "video/webm" : "video/x-matroska";
  if (at(b, 0, "OggS")) return has("theora") ? "video/ogg" : "audio/ogg";
  if (at(b, 0, "ID3")) return "audio/mpeg";
  if (at(b, 0, "fLaC")) return "audio/flac";
  // A frame of MP3 or AAC, without anything before it.
  if (b.length > 3 && b[0] === 0xff && (b[1]! & 0xf6) === 0xf0) return "audio/aac";
  if (b.length > 3 && b[0] === 0xff && (b[1]! & 0xe6) === 0xe2 && (b[1]! & 0x18) !== 0x08 && b[2]! >> 4 !== 15 && b[2]! >> 4 !== 0 && (b[2]! & 0x0c) !== 0x0c) return "audio/mpeg";
  return null;
}

/** Only what is on the list: every object also has a "constructor", and a file can be named like that. */
const of = (list: Record<string, string>, key: string) => (Object.hasOwn(list, key) ? list[key] : undefined);
/** Formats that are a zip inside: the name tells them apart until the converter has looked. */
const ZIPS: Record<string, string> = {
  docx: "Word document", xlsx: "Excel workbook", xlsm: "Excel workbook", pptx: "PowerPoint slides", odt: "Text document", ods: "Spreadsheet", odp: "Slides", epub: "E-book",
  jar: "Java program", apk: "Android app", whl: "Python package",
};

const TEXTS: Record<string, string> = {
  md: "Markdown", markdown: "Markdown", csv: "Table", tsv: "Table", json: "JSON", jsonl: "JSON lines", ndjson: "JSON lines", ipynb: "Notebook", html: "Page", htm: "Page", svg: "Drawing", xml: "XML",
  yml: "YAML", yaml: "YAML", toml: "TOML", ini: "Settings", conf: "Settings", cfg: "Settings", env: "Settings", log: "Log", srt: "Subtitles", vtt: "Subtitles", ics: "Calendar", eml: "Mail", vcf: "Contacts",
  tex: "LaTeX", sql: "SQL", diff: "Changes", patch: "Changes", rtf: "Text document",
};
const CODE = new Set("js mjs cjs jsx ts tsx css scss py go rs rb java kt swift c h cpp hpp cs php sh bash zsh fish ps1 bat lua r vue svelte pl scala dart zig nim ex exs hs clj ml asm s gradle cmake mk".split(" "));
export const extOf = (name: string) => /\.([^./]+)$/.exec(name)?.[1]?.toLowerCase() ?? "";

export function textLabel(name: string): string {
  const e = extOf(name);
  return of(TEXTS, e) ?? (CODE.has(e) || /(^|\/)(dockerfile|makefile)$/i.test(name) ? "Code" : "Text");
}
/** What stands between the columns of a table; null: it isn't one. */
export const separatorOf = (name: string, beginning: string): string | null => {
  const e = extOf(name);
  if (e === "tsv") return "\t";
  if (e !== "csv") return null;
  const line = beginning.slice(0, 10_000).split("\n", 1)[0]!;
  const count = (c: string) => line.split(c).length;
  return [",", ";", "\t", "|"].reduce((best, c) => (count(c) > count(best) ? c : best));
};

/** The cells of the first rows of a table, as people quote them ("a, b", "" for a quote). */
export function tableRows(text: string, separator: string, most: number): string[][] {
  const rows: string[][] = [];
  let [row, cell, quoted]: [string[], string, boolean] = [[], "", false];
  for (let i = 0; i < text.length && rows.length < most; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === separator) {
      row.push(cell);
      cell = "";
    }
    else if (c === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      [row, cell] = [[], ""];
    } else cell += c;
  }
  if (rows.length < most && (cell || row.length)) rows.push([...row, cell]);
  return rows;
}
