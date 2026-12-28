// The files of the session's folder as HIC's pages see them, only while somebody looks: a folder's list, a text in pieces, or a
// picture, a video or a sound. Any of them can be saved, piece by piece. What is open follows what changes on the disk. Nothing here writes, and nothing outside of the folder is shown.

import { type FileHandle, lstat, open, opendir, realpath } from "node:fs/promises";
import { constants, type Stats } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { fit, type Said } from "./protocol.ts";
import { Hider } from "./secrets.ts";

/** How often the disk is asked, and a page gets its next piece of a text. */
const EVERY = 1000, PACE = 120;
const PIECE = 64 * 1024;
/** So much of a text is shown, and so many entries of a folder, the first of so many. */
const TEXT = 1024 * 1024, ENTRIES = 1000, READ = 10_000;
export const PICTURE = 20 * 1024 * 1024;
const LOOKS = 8, PATH = 2000;
/** So much of a file goes at once, and so many texts are on their way at a time. */
export const PART = 4 * 1024 * 1024;
const LOADS = 6, START = 8000;

export type Why = "missing" | "outside" | "secret" | "denied" | "large" | "other" | "failed";
export interface Entry { name: string; dir?: true; size?: number }

/** Files and folders that are there to hold passwords and keys. In others they're hidden one by one (secrets.ts). */
const KEEPERS = /^(?:\.env(?:\.(?!example$|sample$|template$|dist$|defaults?$).*)?|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx?|ppk|asc|gpg|env)|id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|[._]netrc|\.pgpass|\.my\.cnf|\.htpasswd|\.npmrc|\.yarnrc\.yml|\.pypirc|\.git-credentials|\.vault-token|credentials(?:\.(?:json|ya?ml|toml|csv|db))?|(?:auth|secrets?|service[-_]?account.*|client_secret.*)\.(?:json|ya?ml|toml|txt)|\.terraform\.tfstate|.*\.tfstate(?:\.backup)?|\..*_history)$/i;
export const KEEPER_FOLDERS: ReadonlySet<string> = new Set([".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".password-store"]);
export const keepsSecrets = (path: string): boolean => KEEPERS.test(basename(path)) || path.split(/[\\/]/).some((p) => KEEPER_FOLDERS.has(p.toLowerCase()));

/** By its first bytes: a name can say anything. */
export function isPicture(b: Uint8Array): boolean {
  const at = (from: number, s: string) => s === String.fromCharCode(...b.subarray(from, from + s.length));
  return at(0, "\x89PNG") || at(0, "\xff\xd8\xff") || at(0, "GIF8") || (at(0, "RIFF") && at(8, "WEBP")) || at(4, "ftypavif");
}

/** What a browser may be able to play, by the first bytes. Undefined: it's something else. (web/server/src/files/kind.ts has the same.) */
export function mediaType(b: Uint8Array): string | undefined {
  const at = (from: number, s: string) => s === String.fromCharCode(...b.subarray(from, from + s.length));
  if (at(4, "ftyp")) return at(8, "avi") || at(8, "hei") || at(8, "mif1") || at(8, "msf1") || at(8, "crx ") ? undefined : at(8, "M4A") || at(8, "M4B") ? "audio/mp4" : at(8, "qt  ") ? "video/quicktime" : "video/mp4";
  if (at(0, "\x1a\x45\xdf\xa3")) return String.fromCharCode(...b.subarray(0, 64)).includes("webm") ? "video/webm" : "video/x-matroska";
  if (at(0, "OggS")) return String.fromCharCode(...b.subarray(0, 64)).includes("theora") ? "video/ogg" : "audio/ogg";
  if (at(0, "ID3")) return "audio/mpeg";
  if (at(0, "fLaC")) return "audio/flac";
  if (at(0, "RIFF") && at(8, "WAVE")) return "audio/wav";
  // A frame of MP3 or AAC, without anything before it. (UTF-16 begins with ff fe, which is none.)
  if (b[0] === 0xff && (b[1]! & 0xf6) === 0xf0 && b.length > 3) return "audio/aac";
  if (b[0] === 0xff && (b[1]! & 0xe6) === 0xe2 && (b[1]! & 0x18) !== 0x08 && b.length > 3 && b[2]! >> 4 !== 15 && b[2]! >> 4 !== 0 && (b[2]! & 0x0c) !== 0x0c) return "audio/mpeg";
  return undefined;
}
/** Something people read, by how it begins: no signs that only programs write. */
export function isText(b: Uint8Array): boolean {
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return false; // %PDF
  for (let i = 0; i < Math.min(START, b.length); i++) { const c = b[i]!; if (c < 7 || (c > 13 && c < 27) || c === 28 || c === 29) return false; }
  return true;
}

/** A piece of a file that a page saves or plays. `last`: there's nothing after it. */
export interface Part { bytes: Buffer; type: string; v: string; last: boolean; /** Of the whole file; a text doesn't have one, as secrets in it are hidden. */ size?: number }
/** A text on its way: how far it was read, and what is ready. A letter is a byte here, so whatever isn't hidden stays as it is. */
interface Load { stamp: string; at: number; hider: Hider; ready: Buffer[]; bytes: number; over: boolean }

interface Look {
  path: unknown;
  /** What was on the disk when it was looked at last. */
  stamp: string;
  /** The text as it should be on the page, and as it is there now; undefined: it isn't a text. */
  want: string | undefined; sent: string;
  /** The page has the beginning of this text. */
  begun: boolean;
  size: number; cut: boolean;
  /** From the beginning again. */
  anew: boolean;
}
/** `id`: which one it is on the disk, `stamp`: and how it is. `at`: when it was changed. */
export interface Place { path: string; dir: boolean; size: number; stamp: string; id: string; at: number }

export interface BrowseOptions {
  /** The session's folder. */
  root: () => string;
  say: (m: Said) => void;
  secrets: () => readonly string[];
  every?: number; pace?: number;
}

const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
/** The order people expect, and always the same one. The page sorts in the same way (web/ui/src/remote/tree.ts). */
export const inOrder = (a: string, b: string): number => order.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
/** A name that isn't plain couldn't be asked for: it goes to the page and back. */
export const isName = (n: string): boolean => n.length <= 255 && !/[\p{C}/]/u.test(n);
/** A path as the page makes them of names: each step goes down. "" is the folder itself. */
export const isPath = (p: unknown): p is string => typeof p === "string" && p.length <= PATH && (p === "" || p.split("/").every((n) => n !== "" && n !== "." && n !== ".." && isName(n)));
const pause = (ms: number) => new Promise<void>((done) => { setTimeout(done, ms).unref?.(); });
export const why = (e: unknown): Why => { const c = (e as { code?: string } | null)?.code; return c === "EACCES" || c === "EPERM" ? "denied" : c === "ENOENT" || c === "ENOTDIR" || c === "ELOOP" ? "missing" : "failed"; };

/** Of a file or a folder: which one it is, and how it is. (Windows may call the same disk by two numbers, by a path and by an open file.) */
export const marks = (s: Stats) => ({ id: process.platform === "win32" ? `${s.ino}` : `${s.dev}-${s.ino}`, stamp: `${s.ino}-${Math.round(s.mtimeMs * 1000)}-${s.size}` });

/** Where a path leads, if that is in the session's folder. */
export async function placeIn(folder: string, path: unknown): Promise<Place | Why> {
  if (typeof path !== "string" || path.length > PATH || path.includes("\0")) return "missing";
  try {
    const root = await realpath(folder), inside = (p: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);
    const asked = resolve(root, path);
    if (!inside(asked)) return "outside";
    // A link can lead out.
    const real = await realpath(asked);
    if (!inside(real)) return "outside";
    // (Of this very path: a link that has taken its place by now isn't followed.)
    const s = await lstat(real);
    // Not a pipe or a device: opening one can wait for ever.
    if (!s.isDirectory() && !s.isFile()) return "other";
    return { path: real, dir: s.isDirectory(), size: s.size, at: s.mtimeMs, ...marks(s) };
  } catch (e) { return why(e); }
}
/** What is in a folder that placeIn found `at` this path: folders first. Of a link it says only what is in the session's folder too.
 * `now`: the folder afterwards. Null: it's another one by then, such as a link that leads out, and maybe that one was read. */
export async function listIn(folder: string, asked: unknown, at: Place): Promise<{ folder: { list: Entry[]; more?: true }; now: Place } | null> {
  const { path } = at;
  const all: { name: string; dir: boolean; link: boolean; size?: number }[] = [];
  let more = false;
  for await (const d of await opendir(path, { bufferSize: 500 })) {
    if (all.length >= READ) { more = true; break; }
    if (isName(d.name)) all.push({ name: d.name, dir: d.isDirectory(), link: d.isSymbolicLink() }); else more = true;
  }
  for (const e of all.filter((e) => e.link).slice(0, ENTRIES)) {
    const to = await placeIn(folder, join(path, e.name));
    if (typeof to !== "string") Object.assign(e, to.dir ? { dir: true } : { size: to.size });
  }
  all.sort((a, b) => Number(b.dir) - Number(a.dir) || inOrder(a.name, b.name));
  const list = all.slice(0, ENTRIES);
  // Not all at once: pi asks the disk too.
  for (let i = 0; i < list.length; i += 50) await Promise.all(list.slice(i, i + 50).map(async (e) => {
    if (!e.dir && !e.link) try { const s = await lstat(join(path, e.name)); if (s.isFile()) e.size = s.size; } catch { /* it's gone */ }
  }));
  const now = await placeIn(folder, asked);
  return typeof now === "string" || now.path !== at.path || now.id !== at.id ? null : { folder: { list: list.map(({ name, dir, size }) => (dir ? { name, dir } : size === undefined ? { name } : { name, size })), ...(more || all.length > ENTRIES ? { more: true } : {}) }, now };
}
/** The beginning of a file that placeIn found. Null: something else has taken its place, such as a link that leads out. */
export async function readStart(at: Place, most: number): Promise<Buffer | null> {
  // (Without waiting, if it's a pipe by now. Windows has no such thing.)
  const f = await openAt(at);
  if (!f) return null;
  try { return await readFrom(f, 0, Math.min(most, (await f.stat()).size)); } finally { await f.close(); }
}
async function openAt(at: Place): Promise<FileHandle | null> {
  const f = await open(at.path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try { if (marks(await f.stat()).id === at.id) return f; } catch (e) { await f.close(); throw e; }
  await f.close();
  return null;
}
async function readFrom(f: FileHandle, from: number, most: number): Promise<Buffer> {
  const b = Buffer.alloc(most);
  let n = 0;
  while (n < b.length) { const { bytesRead } = await f.read(b, n, b.length - n, from + n); if (bytesRead === 0) break; n += bytesRead; }
  return b.subarray(0, n);
}
/** pi goes on in between. */
export async function hideIn(text: string, secrets: readonly string[]): Promise<string> {
  const h = new Hider(secrets);
  let out = "";
  for (let i = 0; i < text.length; i += 16_384) { out += h.push(text.slice(i, i + 16_384)); await new Promise((done) => setImmediate(done)); }
  return out + h.end();
}

export class Browse {
  private readonly o: BrowseOptions;
  private readonly looks = new Map<string, Look>();
  constructor(o: BrowseOptions) { this.o = o; }

  look(to: string, path: unknown): void {
    if (this.looks.size >= LOOKS) { this.o.say({ t: "file", to, none: { why: "failed" } }); return; }
    const l: Look = { path, stamp: "", want: undefined, sent: "", begun: false, size: 0, cut: false, anew: false };
    this.looks.set(to, l);
    void this.follow(to, l);
  }
  unlook(to: string): void { this.looks.delete(to); }
  /** What was sent got lost on the way. */
  again(): void { for (const l of this.looks.values()) l.anew = true; }
  close(): void { this.looks.clear(); this.loads.clear(); }

  private async follow(to: string, l: Look): Promise<void> {
    const here = () => this.looks.get(to) === l;
    while (here()) {
      try { await this.turn(to, l, here); } catch (e) { if (here()) this.none(to, l, why(e)); }
      await pause(l.want !== undefined && l.want !== l.sent ? this.o.pace ?? PACE : this.o.every ?? EVERY);
    }
  }

  private async turn(to: string, l: Look, here: () => boolean): Promise<void> {
    if (l.anew) Object.assign(l, { anew: false, stamp: "", want: undefined, sent: "", begun: false });
    // First all of what was read, then what became of it since.
    if (l.want !== undefined && l.want !== l.sent) { this.piece(to, l); return; }
    const at = await placeIn(this.o.root(), l.path);
    if (!here()) return;
    if (typeof at === "string") { this.none(to, l, at); return; }
    if (at.stamp === l.stamp) return;
    if (at.dir) {
      const got = await listIn(this.o.root(), l.path, at);
      if (got && here()) { this.other(l, at.stamp); this.o.say({ t: "file", to, folder: got.folder }); }
      return;
    }
    if (keepsSecrets(at.path)) { this.none(to, l, "secret", at); return; }
    const bytes = await readStart(at, TEXT + 1);
    if (!bytes || !here()) return;
    if (isPicture(bytes)) {
      if (at.size > PICTURE) { this.none(to, l, "large", at); return; }
      this.other(l, at.stamp);
      this.o.say({ t: "file", to, picture: { size: at.size, v: at.stamp } });
      return;
    }
    const type = mediaType(bytes);
    if (type !== undefined) {
      this.other(l, at.stamp);
      this.o.say({ t: "file", to, media: { size: at.size, v: at.stamp, type } });
      return;
    }
    if (!isText(bytes)) { this.none(to, l, "other", at); return; }
    const cut = bytes.length > TEXT;
    const text = await hideIn(this.decode(cut ? bytes.subarray(0, TEXT) : bytes, cut), this.o.secrets());
    if (!here()) return;
    Object.assign(l, { stamp: at.stamp, want: text, size: at.size, cut });
    if (!l.begun || l.want !== l.sent) this.piece(to, l);
  }

  /** It isn't a text (any more). */
  private other(l: Look, stamp: string): void { Object.assign(l, { stamp, want: undefined, sent: "", begun: false }); }
  /** Why there is nothing to see. Said once, until it's something else. */
  private none(to: string, l: Look, why: Why, at?: Place): void {
    const stamp = at?.stamp ?? why;
    if (l.stamp === stamp) return;
    this.other(l, stamp);
    this.o.say({ t: "file", to, none: { why, ...(at ? { size: at.size } : {}) } });
  }

  /** What is different between the page and the disk: one place in the text, of which so much goes at once. */
  private piece(to: string, l: Look): void {
    const sent = l.sent, want = l.want!, least = Math.min(sent.length, want.length);
    let from = 0, end = 0;
    while (from < least && sent.charCodeAt(from) === want.charCodeAt(from)) from++;
    while (end < least - from && sent.charCodeAt(sent.length - 1 - end) === want.charCodeAt(want.length - 1 - end)) end++;
    const add = fit(want.slice(from, want.length - end), PIECE).text, del = sent.length - from - end;
    l.sent = sent.slice(0, from) + add + sent.slice(from + del);
    // Half a character at the very end of a piece would never go.
    if (add === "" && del === 0 && l.sent !== want) l.want = l.sent;
    this.o.say({ t: "file", to, text: { from, del, add, size: l.size, ...(l.begun ? {} : { fresh: true }), ...(l.sent === l.want ? { whole: true } : {}), ...(l.cut ? { cut: true } : {}) } });
    l.begun = true;
  }

  private decode(b: Buffer, cut: boolean): string {
    const text = b.toString("utf8").replace(/^\ufeff/, "").replace(/\r\n/g, "\n");
    if (!cut) return text;
    // Up to the end of a line, so that no word and no secret is only half there.
    const line = text.lastIndexOf("\n");
    return line > 0 ? text.slice(0, line + 1) : text.replace(/\ufffd+$/, "");
  }
  private readonly loads = new Map<string, Load>();
  /** A piece of any file that may be seen, from a byte on. A text goes from its beginning to its end under one `load`, with its secrets hidden. */
  async part(path: unknown, from: unknown, most: unknown, load: unknown): Promise<Part | Why> {
    if (!Number.isSafeInteger(from) || (from as number) < 0 || !Number.isSafeInteger(most) || (most as number) < 1) return "failed";
    const at = await placeIn(this.o.root(), path);
    if (typeof at === "string") return at;
    if (at.dir) return "other";
    if (keepsSecrets(at.path)) return "secret";
    try {
      const f = await openAt(at);
      if (!f) return "failed";
      try {
        const head = await readFrom(f, 0, START), picture = isPicture(head), media = picture ? undefined : mediaType(head);
        if (!picture && media === undefined && isText(head)) return await this.textPart(f, at, from as number, typeof load === "string" ? load.slice(0, 100) : "");
        const bytes = await readFrom(f, from as number, Math.min(most as number, PART));
        return { bytes, type: media ?? "application/octet-stream", v: at.stamp, size: at.size, last: (from as number) + bytes.length >= at.size };
      } finally { await f.close(); }
    } catch (e) { return why(e); }
  }
  private async textPart(f: FileHandle, at: Place, from: number, id: string): Promise<Part | Why> {
    let l = this.loads.get(id);
    if (from === 0) {
      // (A secret that isn't plain is looked for as its bytes are.)
      l = { stamp: at.stamp, at: 0, hider: new Hider(this.o.secrets().map((s) => Buffer.from(s, "utf8").toString("latin1"))), ready: [], bytes: 0, over: false };
      this.loads.delete(id);
      this.loads.set(id, l);
      if (this.loads.size > LOADS) this.loads.delete(this.loads.keys().next().value!);
    }
    // It changed meanwhile, or another one took its place: half of each would be neither.
    if (!l || l.stamp !== at.stamp) return "failed";
    const add = (text: string) => { const b = Buffer.from(text, "latin1"); l.ready.push(b); l.bytes += b.length; };
    while (!l.over && l.bytes < PART) {
      const b = await readFrom(f, l.at, 256 * 1024);
      l.at += b.length;
      for (let i = 0; i < b.length; i += 16_384) { add(l.hider.push(b.toString("latin1", i, i + 16_384))); await new Promise((done) => setImmediate(done)); }
      if (b.length === 0) { add(l.hider.end()); l.over = true; }
    }
    const all = Buffer.concat(l.ready), bytes = all.subarray(0, PART), rest = all.subarray(PART);
    l.ready = rest.length ? [rest] : [];
    l.bytes = rest.length;
    const last = l.over && rest.length === 0;
    if (last) this.loads.delete(id);
    return { bytes, type: "text/plain", v: at.stamp, last };
  }
  /** The bytes of a picture, or why not. */
  async picture(path: unknown): Promise<Buffer | Why> {
    const at = await placeIn(this.o.root(), path);
    if (typeof at === "string") return at;
    if (at.dir) return "other";
    if (keepsSecrets(at.path)) return "secret";
    if (at.size > PICTURE) return "large";
    try { const b = await readStart(at, PICTURE); return !b ? "failed" : isPicture(b) ? b : "other"; } catch (e) { return why(e); }
  }
}
