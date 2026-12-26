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
  if (m) throw new PathError(`Only text files can be written, not ${m[0].toLowerCase()}. With run_python, if you have it, you can make one: save it in out/. Else use .md for a document, .html for a page or .svg for a drawing.`);
}
export const isTextName = (path: string) => !BINARY.test(path);

/** Where the user's own files are. Only they put something in there, and it stays as it came. */
export const UPLOADS = "uploads";
export const inUploads = (path: string) => path === UPLOADS || path.startsWith(`${UPLOADS}/`);

/** The name of a file from someone's computer, made into one that `cleanPath` takes. */
export function uploadName(raw: string): string {
  const last = normalized(raw.toWellFormed(), "NFC").split(/[\\/]/).pop()!;
  let name = last.replace(/[\p{C}\u2028\u2029]/gu, "").replace(/:/g, "-").replace(/^~+/, "").replace(/\s+/g, " ").trim();
  if (!name || name === "." || name === "..") name = "file";
  if (name.length > MAX_NAME - 6) {
    const ext = /\.[^. ]{1,12}$/.exec(name)?.[0] ?? "";
    name = name.slice(0, MAX_NAME - 6 - ext.length).toWellFormed().replace(/\uFFFD$/, "").trim() + ext;
  }
  return name;
}

/** The path in the chat for a file that a program named: it can be called anything. Never in uploads/. */
export function madePath(raw: string): string {
  let path: string;
  try {
    path = cleanPath(raw);
  } catch {
    path = uploadName(raw.slice(-1000));
  }
  const parts = path.split("/");
  while (parts.length > 1 && parts[0] === UPLOADS) parts.shift();
  path = parts.join("/");
  return path === UPLOADS ? "file" : path;
}

/** `path`, or with a number when that name is taken: "report (2).pdf". */
export function freePath(path: string, taken: (path: string) => boolean): string {
  if (!taken(path)) return path;
  const [, stem, ext] = /^(.*[^/])(\.[^./]*)$/s.exec(path) ?? ["", path, ""];
  for (let n = 2; ; n++) {
    const next = `${stem} (${n})${ext}`;
    if (!taken(next)) return next;
  }
}

/** Whether a name fits a pattern with `*` for any letters. Without "/" in the pattern, only the last part of the path counts. */
export function fits(path: string, pattern: string): boolean {
  const text = (pattern.includes("/") ? path : path.slice(path.lastIndexOf("/") + 1)).toLowerCase();
  const want = pattern.toLowerCase();
  let [t, w, star, back] = [0, 0, -1, 0];
  while (t < text.length) {
    if (w < want.length && want[w] === "*") [star, back] = [w++, t];
    else if (w < want.length && want[w] === text[t]) [t, w] = [t + 1, w + 1];
    else if (star !== -1) [w, t] = [star + 1, ++back];
    else return false;
  }
  while (want[w] === "*") w++;
  return w === want.length;
}
