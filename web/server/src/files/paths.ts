// File names in a chat's file space (INF-6). They're keys in a table, never paths on a disk; the rules keep them
// readable and safe as download names.

import { normalized } from "./unicode.ts";

export const MAX_PATH = 160;
const MAX_NAME = 100;
const MAX_DEPTH = 6;
/** Formats that aren't text: writing words into them would give a broken file. */
const BINARY = /\.(pdf|docx?|xlsx?|pptx?|odt|ods|odp|png|jpe?g|gif|webp|avif|bmp|ico|zip|gz|tar|7z|rar|exe|dll|bin|mp[34]|wav|ogg|mov|avi|webm|woff2?|ttf|otf|sqlite|db)$/i;

export class PathError extends Error {}

/** The name as it's stored, or a PathError that tells the model what to do. */
export function cleanPath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) throw new PathError("path is required, such as notes.md");
  // Checked before anything is trimmed off: control characters, and invisible ones that make two names look alike.
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(raw)) throw new PathError("The path has control characters in it. Use a plain name such as notes.md.");
  const path = normalized(raw, "NFC").toWellFormed().trim().replace(/^(?:\.?\/)/, "");
  const shown = JSON.stringify(path.slice(0, 80));
  if (path.length > MAX_PATH) throw new PathError(`The path is too long (at most ${MAX_PATH} characters).`);
  if (/[\\:]/.test(path) || path.startsWith("~")) throw new PathError(`${shown} isn't allowed: use a plain name such as notes.md, with "/" for folders.`);
  const parts = path.split("/");
  if (parts.some((p) => p === "." || p === "..")) throw new PathError(`${shown} isn't allowed: "." and ".." can't be used. Files live in this chat only.`);
  if (parts.some((p) => p === "")) throw new PathError(`${shown} isn't a file name. Use a plain name such as notes.md.`);
  if (parts.some((p) => p !== p.trim())) throw new PathError(`${shown} has spaces at the start or end of a name.`);
  if (parts.some((p) => p.length > MAX_NAME)) throw new PathError(`A name in the path is too long (at most ${MAX_NAME} characters).`);
  if (parts.length > MAX_DEPTH) throw new PathError(`Too many folders (at most ${MAX_DEPTH - 1}).`);
  return path;
}

export function checkTextName(path: string) {
  const m = BINARY.exec(path);
  if (m) throw new PathError(`Only text files can be written, not ${m[0].toLowerCase()}. Use .md for a document, .html for a page or .svg for a drawing.`);
}
