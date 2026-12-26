// The model's file tools: read, ls, view, search, write, edit, move, copy and delete. The names, parameters and answers of read,
// write, edit and ls are those of pi's own (@earendil-works/pi-coding-agent 1.10.0, MIT; see ../../NOTICE). There's no disk
// behind them: a file is rows in the chat's database (state.ts) or something the user uploaded, reached only through FileLog.
// Nothing in this folder may import a file system, a process or Bun's file functions; test/files.test.ts checks that.

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { FileView, Picture } from "../steps.ts";
import { type Bytes, bytesOf, type LineIndex, lineIndexOf } from "./bytes.ts";
import { delta } from "./delta.ts";
import { applyEdits, prepareEditArguments, type Edit } from "./edit-diff.ts";
import { type Found, hexBytes, type Hit, MODES, type Mode, patternOf, type Query } from "./find.ts";
import { about, TELL } from "./intro.ts";
import { byteLength, countLines, formatSize, int, READ_MAX_BYTES, READ_MAX_LINES } from "./lines.ts";
import { checkTextName, cleanPath, fits, inUploads, isTextName, UPLOADS } from "./paths.ts";
import { cellRange, pageRange, type Parted, partText, readCells, readParts, sheetList, sheetNames } from "./parts.ts";
import { HEX_BYTES, readHex, readStrings, readText, said } from "./reading.ts";
import { Files, versionOf, type FileOp, type FileRow, type FileState, type Upload } from "./state.ts";
import { normalized } from "./unicode.ts";

export const LIMITS = {
  /** One file that the model writes. */
  file: 256 * 1024,
  /** One file that it changes: a copy of something uploaded can be larger. Each change stores it anew. */
  edited: 2 * 1024 * 1024,
  /** Files in a chat at one time, with those of the user. */
  files: 200,
  /** Everything stored for a chat as text, old states included. */
  stored: 64 * 1024 * 1024,
};
export type Limits = typeof LIMITS;
/** Hits in one answer of `search`. */
const HITS = 40;

export interface NewChange { path: string; op: FileOp; content: string | null; versions?: boolean | null; title?: string | null; ref?: string | null; to_path?: string | null; blob_id?: string | null; by_user?: boolean }
/** A file to look through: its text from the database, or what was uploaded. */
export interface Searched { path: string; content?: string; upload?: Upload }
/** The database and the uploaded files, as far as the tools need them. */
export interface FileLog {
  add(change: NewChange & { size: number; lines: number }): FileRow;
  content(id: string): string | null;
  /** Bytes stored for the chat, over all branches. */
  stored(): number;
  /** What was uploaded, as it came. */
  original(u: Upload): Bytes;
  /** Its text, in UTF-8. */
  text(u: Upload): Bytes;
  search(files: Searched[], q: Query, signal?: AbortSignal): Promise<Found>;
  /** Pictures of pages, or of a part of one; of a picture, a part of it. */
  looks(u: Upload, numbers: number[], area: Area | null, signal?: AbortSignal): Promise<Picture[]>;
}
/** A part of a page, each from 0 to 1, from the top left corner. */
export interface Area { x: number; y: number; width: number; height: number }

/** What a copy can be edited of. */
const isText = (u: Upload) => u.info.way === "text" || u.info.plain === true;
const textSizeOf = (u: Upload) => (u.info.plain ? u.size : (u.info.textSize ?? u.size));

/** The files at one point of the chat, and changing them there. */
export class FileSpace {
  constructor(readonly files: Files, private readonly log: FileLog, private readonly limits: Limits = LIMITS) {}

  need(path: string): FileState {
    const f = this.files.get(path);
    if (f) return f;
    if (this.files.isFolder(path)) throw new Error(`${path} is a folder. ls shows what is in it.`);
    const names = this.files.list().map((x) => x.path);
    const list = names.length ? ` Files in this chat: ${names.slice(0, 20).join(", ")}${names.length > 20 ? ", …" : ""}.` : " This chat has no files yet.";
    throw new Error(`File not found: ${path}.${list}`);
  }

  /** The one way to what is in a file: its bytes, and where the lines of its text are (null: it has no text). */
  open(f: FileState): { original: Bytes; text: { bytes: Bytes; index: LineIndex; parted: Parted | null } | null } {
    const u = f.upload;
    if (u) return { original: this.log.original(u), text: u.info.index ? { bytes: this.log.text(u), index: u.info.index, parted: u.info.unit && u.info.unit !== "document" ? { unit: u.info.unit, parts: u.info.parts! } : null } : null };
    const text = this.text(f);
    const bytes = bytesOf(text);
    return { original: bytes, text: { bytes, index: lineIndexOf(text), parted: null } };
  }

  /** The text of a file of the model. */
  text(f: FileState): string {
    const c = f.upload ? null : this.log.content(f.id);
    if (c === null) throw new Error(`Could not read ${f.path}.`);
    return c;
  }

  looks(u: Upload, numbers: number[], area: Area | null, signal?: AbortSignal): Promise<Picture[]> {
    return this.log.looks(u, numbers, area, signal);
  }

  /** For `edit`: why not, in words that help. */
  editable(path: string): FileState {
    const f = this.need(path);
    if (!f.upload) return f;
    const size = textSizeOf(f.upload);
    if (!isText(f.upload)) throw new Error(`${path} isn't a text file, so edit can't change it. With run_python, if you have it, you can: open it there and save it in out/.${f.upload.info.way === "document" ? " Or write what you need into a new file." : ""}`);
    if (size > this.limits.edited) throw new Error(`${path} is ${formatSize(size)}. Files over ${formatSize(this.limits.edited)} can be read and searched, but not edited. Write a new file with the part you need.`);
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!inUploads(path)) throw new Error(`${path} can't be edited as it is. Copy it to another name first, then edit the copy.`);
    throw new Error(`${path} is the user's own file and stays as it is. Copy it first (copy with path "${path}" and to "${name}"), then edit ${name}.`);
  }

  /** Stores a new text; null when nothing changed. */
  put(path: string, op: "write" | "edit", content: string, versions: boolean | null, title: string | null = null): FileRow | null {
    if (/\u0000/.test(content)) throw new Error(`${path} can only hold text.`);
    content = content.toWellFormed();
    const size = byteLength(content);
    const most = op === "edit" ? this.limits.edited : this.limits.file;
    if (size > most) throw new Error(`${path} would be ${formatSize(size)}, over the limit of ${formatSize(most)} for one file. Make it shorter or split it into several files.`);
    const old = this.files.get(path);
    if (!old || old.upload) {
      if (old && inUploads(path)) throw new Error(`${path} is the user's own file and stays as it is. Use another name.`);
      checkTextName(path);
      if (!old) this.room(path);
    } else if (old.size === size && (versions === null || versions === old.versions) && (title === null || title === old.title) && !old.ask && this.text(old) === content) return null;
    this.fitsIn(size);
    return this.change({ path, op, content, versions, title }, size, countLines(content));
  }

  private fitsIn(size: number) {
    if (this.log.stored() + size > this.limits.stored) throw new Error("The storage for this chat's files is full, so this change can't be saved. Tell the user to go on in a new chat.");
  }

  /** A new file can have this name. */
  private room(path: string) {
    if (inUploads(path)) throw new Error(`${UPLOADS}/ is only for the user's own files. Use another folder or none.`);
    if (this.files.list().length >= this.limits.files) throw new Error(`This chat already has ${this.limits.files} files, the most it can hold. Change an existing file, or ask to delete one first.`);
    this.clash(path);
  }
  private clash(path: string, moved?: string) {
    if (this.files.isFolder(path)) throw new Error(`${path} can't be made: there is a folder with that name.`);
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (folder !== moved && this.files.get(folder)) throw new Error(`${path} can't be made: ${folder} is a file, not a folder.`);
    }
  }

  /** The name a file gets when it's put at `to`: a folder there keeps the file's own name. */
  private target(from: string, raw: unknown): string {
    const text = typeof raw === "string" ? raw.trim() : "";
    const name = from.slice(from.lastIndexOf("/") + 1);
    if (text === "/" || text === "." || text === "./") return name;
    const to = cleanPath(text.replace(/\/+$/, "") || raw);
    const full = text.endsWith("/") || (this.files.isFolder(to) && to !== from) ? cleanPath(`${to}/${name}`) : to;
    if (this.files.get(full)) throw new Error(`${full} is there already. Choose another name.`);
    return full;
  }

  copy(path: string, to: unknown): FileState {
    const f = this.need(path);
    const target = this.target(path, to);
    this.room(target);
    const u = f.upload;
    if (!u) {
      const content = this.text(f);
      checkTextName(target);
      this.fitsIn(f.size);
      this.change({ path: target, op: "write", content, versions: f.versions, title: f.title }, f.size, f.lines);
    } else this.change({ path: target, op: "write", content: null, versions: false, blob_id: u.id }, u.size, f.lines);
    return this.need(target);
  }

  /** The same for what was uploaded, when it's a text that can be worked on: from then on it's the model's file. */
  async copyText(path: string, to: unknown): Promise<FileState> {
    const u = this.files.get(path)?.upload;
    if (!u || !isText(u) || textSizeOf(u) > this.limits.edited) return this.copy(path, to);
    const b = u.info.plain ? this.log.original(u) : this.log.text(u);
    const content = new TextDecoder().decode(await b.read(0, b.size));
    const target = this.target(path, to);
    checkTextName(target);
    this.room(target);
    const size = byteLength(content);
    this.fitsIn(size);
    this.change({ path: target, op: "write", content, versions: true }, size, countLines(content));
    return this.need(target);
  }

  /** A text from elsewhere (an artifact), as a file of the model's from then on: it can be as long as one that is edited. */
  bring(path: string, content: string, title: string | null): FileState {
    const size = byteLength(content);
    if (size > this.limits.edited) throw new Error(`This is ${formatSize(size)}, over the limit of ${formatSize(this.limits.edited)} for one file.`);
    if (!this.files.get(path)) {
      checkTextName(path);
      this.room(path);
    }
    this.fitsIn(size);
    this.change({ path, op: "write", content, versions: true, title }, size, countLines(content));
    return this.need(path);
  }

  /** What a program made (python/tool.ts), under a path from `madePath`: the next version of what is there, or a new file. A text
   * that can be edited is kept as one; `keep` stores anything else. Null: it's the same as before. */
  async save(path: string, bytes: Uint8Array, keep: (path: string, bytes: Uint8Array) => Promise<Upload>): Promise<FileState | null> {
    const old = this.files.get(path);
    if (!old) this.room(path);
    else if (inUploads(path)) throw new Error(`${path} is the user's own file and stays as it is.`);
    else if (old.size === bytes.length && Buffer.compare(await this.open(old).original.read(0, old.size), bytes) === 0) return null;
    const versions = old && !old.upload ? null : true;
    const text = textIn(path, bytes, this.limits.edited);
    if (text !== null) {
      this.fitsIn(bytes.length);
      this.change({ path, op: "write", content: text, versions }, bytes.length, countLines(text));
    } else {
      const u = await keep(path, bytes);
      this.files.know(u);
      this.change({ path, op: "write", content: null, versions, blob_id: u.id }, u.size, u.info.index?.lines ?? 0);
    }
    return this.need(path);
  }

  /** The states that a file's text came from, the newest first, as far back as it goes on this path. */
  statesOf(id: string): string[] {
    const out = [id];
    for (let at = this.files.was.get(id); at !== undefined; at = this.files.was.get(at)) out.push(at);
    return out;
  }

  /** A file or a folder to another name or place. */
  move(from: string, to: unknown, byUser = false): string {
    const folder = !this.files.get(from) && this.files.isFolder(from);
    if (!folder) this.need(from);
    const target = this.target(from, to);
    if (target === from) throw new Error(`${from} is there already.`);
    if (folder && target.startsWith(`${from}/`)) throw new Error("A folder can't go into itself.");
    if (!byUser && inUploads(target) && !inUploads(from)) throw new Error(`${UPLOADS}/ is only for the user's own files. Use another folder or none.`);
    this.clash(target, from);
    for (const f of folder ? this.files.under(from) : []) cleanPath(target + f.path.slice(from.length)); // not too deep, not too long
    this.change({ path: from, op: "move", content: null, to_path: target, by_user: byUser });
    return target;
  }

  /** Asks the user; nothing is removed here. */
  ask(path: string): FileRow {
    if (this.files.get(path) || !this.files.isFolder(path)) path = this.need(path).path;
    return this.change({ path, op: "ask", content: null });
  }

  /** The user's own actions. */
  answer(path: string, ask: string, op: "delete" | "keep"): FileRow {
    if (!ask || this.files.askOn(path) !== ask) throw new Error("This question is no longer open.");
    return this.change({ path, op, content: null, ref: ask, by_user: true });
  }
  restore(path: string, id: string): FileRow {
    const f = this.files.all.get(path);
    if (!f || versionOf(f, id) === 0) throw new Error("That version isn't here any more.");
    if (!f.deleted && f.id === id) throw new Error("That is the current version.");
    this.clash(path);
    const u = f.history.find((v) => v.id === id)!.upload;
    if (u) return this.change({ path, op: "restore", content: null, ref: id, blob_id: u.id, by_user: true }, u.size, u.info.index?.lines ?? 0);
    const content = this.log.content(id);
    if (content === null) throw new Error("That version isn't here any more.");
    if (this.log.stored() + byteLength(content) > this.limits.stored) throw new Error("The storage for this chat's files is full.");
    return this.change({ path, op: "restore", content, ref: id, by_user: true }, byteLength(content), countLines(content));
  }
  remove(path: string): FileRow {
    if (!this.files.get(path) && !this.files.isFolder(path)) throw new Error("This isn't here any more.");
    return this.change({ path, op: "delete", content: null, by_user: true });
  }
  makeFolder(raw: unknown): FileRow {
    const path = cleanPath(raw);
    if (this.files.get(path) || this.files.isFolder(path)) throw new Error("There is something with that name already.");
    this.clash(path);
    if (this.files.folders().length >= this.limits.files) throw new Error("There are too many folders.");
    return this.change({ path, op: "folder", content: null, by_user: true });
  }

  /** `where`: a folder, a file or a pattern such as *.csv; nothing: all. */
  search(where: unknown, q: Query, signal?: AbortSignal): Promise<Found> {
    if (q.mode === "hex") hexBytes(q.query);
    else patternOf(q);
    const raw = typeof where === "string" ? where.slice(0, 200).trim().replace(/^\.?\//, "").replace(/\/+$/, "") : "";
    const all = this.files.list();
    const chosen = !raw || raw === "." ? all : raw.includes("*") ? all.filter((f) => fits(f.path, raw)) : all.filter((f) => f.path === raw || f.path.startsWith(`${raw}/`));
    if (raw && !chosen.length) {
      if (raw.includes("*")) throw new Error(`No file fits ${raw}. ls shows the files.`);
      this.need(cleanPath(raw));
    }
    return this.log.search(chosen.map((f) => (f.upload ? { path: f.path, upload: f.upload } : { path: f.path, content: this.text(f) })), q, signal);
  }

  private change(c: NewChange, size = 0, lines = 0): FileRow {
    const row = this.log.add({ ...c, size, lines });
    this.files.apply(row);
    return row;
  }
}

/** The text of a file, if it's one that can be written and edited here; else null. */
function textIn(path: string, bytes: Uint8Array, most: number): string | null {
  // (RTF is written as text, but it's a document.)
  if (bytes.length > most || !isTextName(path) || /\.rtf$/i.test(path) || bytes.includes(0)) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return /^(%PDF-|\{\\rtf)/.test(text) ? null : text;
  } catch {
    return null;
  }
}

/** What a folder holds, with everything below it: each file with what it is, folders that are empty, too. */
export function listFolder(files: Files, folder: string): string[] {
  const inIt = (p: string) => !folder || p.startsWith(`${folder}/`);
  const empty = files.folders().filter((p) => inIt(p) && !files.under(p).length).map((p) => `${p}/ (empty folder)`);
  return [...files.list().filter((f) => inIt(f.path)).map((f) => `${f.path} (${about(f)})`), ...empty];
}

/** One line, without what could make it look like something else; null for none. */
export function cleanTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return [...normalized(raw, "NFC").toWellFormed().replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim()].slice(0, 80).join("").trim() || null;
}

const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });

const words = (n: number, one: string, many: string) => `${int(n)} ${n === 1 ? one : many}`;
const hitLine = (h: Hit) => `${h.path}:${h.place && h.line === undefined ? h.place : h.line !== undefined ? `${h.line}${h.position !== undefined ? ` position ${h.position}` : ""}${h.place ? ` on ${h.place}` : ""}` : `byte ${h.position}`}: ${h.text}`;
/** Pages in one call of `view`: about 1,400 tokens each. */
const LOOKS = 4;

/** "0,50,100,50": x, y, width and height in percent. */
export function areaOf(raw: unknown): Area | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const n = String(raw).split(",").map((s) => Number(s.trim().replace(/%$/, "")) / 100);
  const [x, y, width, height] = n as [number, number, number, number];
  if (n.length !== 4 || !n.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) || width < 0.02 || height < 0.02) throw new Error('area must be x,y,width,height in percent, such as "0,50,100,50" for the lower half.');
  return { x: Math.min(x, 0.98), y: Math.min(y, 0.98), width: Math.min(width, 1 - Math.min(x, 0.98)), height: Math.min(height, 1 - Math.min(y, 0.98)) };
}

type Done = { text: string; view: Partial<FileView>; pictures?: Picture[] };

/** `pictures`: the model can see them. `room`: how many bytes of them a reply can still take, shared with other tools. */
export function makeFileTools(space: FileSpace, o: { pictures: boolean; room?: { left: number } } = { pictures: true }): AgentTool[] {
  const room = o.room ?? { left: Infinity };
  /** Runs a call; what goes wrong is told to the model, and shown shortly in the step. */
  const tool = (
    name: FileView["op"], label: string, description: string, properties: Record<string, object>, required: string[],
    run: (args: Record<string, unknown>, signal?: AbortSignal) => Done | Promise<Done>, prepareArguments?: AgentTool["prepareArguments"],
  ): AgentTool => ({
    name, label, description, parameters: { type: "object", properties, required }, executionMode: "sequential", ...(prepareArguments ? { prepareArguments } : {}),
    async execute(_id, params, signal): Promise<AgentToolResult<{ view: FileView; pictures?: Picture[] }>> {
      const args = params as Record<string, unknown>;
      const path = typeof args.path === "string" ? args.path.slice(0, 200) : "";
      const done = (text: string, view: Partial<FileView>, pictures: Picture[] = [], isError = false) => ({
        content: [{ type: "text" as const, text }, ...pictures.map((p) => ({ type: "image" as const, data: `picture:${p.id}`, mimeType: p.mime }))],
        details: { view: { kind: "file" as const, op: name, path, ...view }, ...(pictures.length ? { pictures } : {}) }, ...(isError ? { isError: true } : {}),
      });
      try {
        if (signal?.aborted) throw new Error("Operation aborted");
        const { text, view, pictures } = await run(args, signal);
        return done(text, view, pictures);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return done(message, { error: message.slice(0, 300) }, [], true);
      }
    },
  });
  const after = (f: FileState): Partial<FileView> => ({ path: f.path, ...(f.title ? { title: f.title } : {}), id: f.id, size: f.size, lines: f.lines, versions: f.versions, v: f.history.length });
  /** Of an uploaded file, what kind it is: its step shows the icon for it. */
  const kindOf = (f: FileState): Partial<FileView> => (f.upload ? { label: f.upload.info.label } : {});

  return [
    tool("read", "Read a file", `Read a file's text, also a document's, up to ${READ_MAX_LINES} lines or ${READ_MAX_BYTES / 1024}KB at a time; the answer says how to get the next part. A binary file is shown as hex and text.`,
      {
        path: str("Path to the file to read"), offset: num("Line number to start reading from (1-indexed)"), limit: num("Maximum number of lines to read"),
        position: num("For a very long line: the byte in it to start from"),
        pages: str('For a document: pages, slides or chapters, such as "12-15"'),
        range: str('For a spreadsheet: the sheet and cells, such as "Sales!A1:F200"'),
        bytes: str(`For a binary file: which bytes to show as hex, such as "0-${HEX_BYTES - 1}"`),
        strings: { type: "boolean", description: "For a binary file: show only the readable text in it" },
      }, ["path"],
      async (a) => {
        const f = space.need(cleanPath(a.path));
        const { original, text } = space.open(f);
        const base = { path: f.path, ...kindOf(f) };
        if (a.strings === true || (a.bytes !== undefined && a.bytes !== null && a.bytes !== "")) {
          const p = await (a.strings === true ? readStrings(original, a.bytes) : readHex(original, a.bytes));
          return { text: said(p), view: { ...base, note: p.note } };
        }
        if (text?.parted) {
          const d = text.parted;
          if (d.unit === "sheet") {
            if (a.pages !== undefined && a.pages !== "" && !a.range) throw new Error(`${f.path} has sheets, not pages: use range, such as "${d.parts[0]!.name}!A1:F200". Sheets: ${sheetNames(d)}.`);
            const r = cellRange(a.range, d, (i) => partText(text.bytes, text.index, d, i).index.lines);
            // Without a range, `offset` and `limit` mean rows, as people would expect.
            const row = Number(a.offset);
            if (!a.range && row >= 1) r.fromRow = Math.min(Math.floor(row), r.toRow);
            if (!a.range && Number(a.limit) >= 1) r.toRow = Math.min(r.toRow, r.fromRow + Math.floor(Number(a.limit)) - 1);
            const p = await readCells(text.bytes, text.index, d, r);
            return { text: `${a.range || d.parts.length === 1 ? "" : `Sheets: ${sheetList(text.index, d)}\n\n`}${said(p)}`, view: { ...base, note: p.note } };
          }
          const { from, to } = a.pages === undefined || a.pages === "" ? { from: 1, to: d.parts.length } : pageRange(a.pages, d.parts.length, Infinity, d.unit);
          const p = await readParts(text.bytes, text.index, d, from, to, a.offset);
          return { text: said(p), view: { ...base, note: p.note } };
        }
        if (text) {
          const p = await readText(text.bytes, text.index, a);
          return { text: said(p), view: { ...base, lines: f.lines, note: p.note } };
        }
        if (f.upload!.info.way === "picture") throw new Error(`${f.path} is a picture (${about(f)}). ${o.pictures ? "Use view to look at it." : "You can't look at pictures."}`);
        // Its bytes would only cost: the person has to hear why.
        if (f.upload!.info.problem) throw new Error(`${f.upload!.info.problem} ${TELL}`);
        const p = await readHex(original);
        return { text: `${f.path}: ${about(f)}. This is how it begins.\n\n${said(p)}`, view: { ...base, note: p.note } };
      }),
    tool("ls", "List files", "List this chat's files, or those in a folder, with their kind, size and length.",
      { path: str("Folder to list (default: everything)") }, [],
      (a) => {
        const raw = typeof a.path === "string" ? a.path.slice(0, 1000).trim().replace(/\/+$/, "") : "";
        const folder = raw === "" || raw === "." ? "" : cleanPath(raw);
        if (folder && space.files.get(folder)) return { text: `${folder} (${about(space.need(folder))})`, view: { path: folder } };
        if (folder && !space.files.isFolder(folder)) throw new Error(`Path not found: ${folder}`);
        const entries = listFolder(space.files, folder);
        return { text: entries.join("\n") || "(empty directory)", view: { path: folder, note: words(folder ? space.files.under(folder).length : space.files.list().length, "file", "files") } };
      }),
    ...(o.pictures ? [
      tool("view", "Look at a file", `Look at pages of a document as pictures (up to ${LOOKS} at a time), or at a picture. For scans, layout, charts and photos; to get text, use read.`,
        {
          path: str("Path to the document or picture"), pages: str('Which pages or slides, such as "3" or "2-4" (default: the first)'),
          area: str('Only a part, larger, for small print: x,y,width,height in percent from the top left, such as "0,50,100,50" for the lower half'),
        }, ["path"],
        async (a, signal) => {
          const f = space.need(cleanPath(a.path));
          const u = f.upload;
          const area = areaOf(a.area);
          const show = (pictures: Picture[], what: string, note: string, notice = ""): Done => {
            const size = pictures.reduce((n, p) => n + p.size, 0);
            if (size > room.left) throw new Error("There is no more room for pictures in this reply. Go on with what you have seen.");
            room.left -= size;
            return { text: `${f.path}${what}:${notice}`, view: { path: f.path, ...kindOf(f), note, pictures: pictures.map((p) => p.id) }, pictures };
          };
          if (u?.info.way === "picture") return show(area ? await space.looks(u, [1], area, signal) : [{ id: u.id, mime: u.mime, size: u.size }], area ? ", a part of it" : "", area ? "A part of it, larger" : "As a picture");
          const looks = u?.info.looks;
          if (u?.info.problem) throw new Error(`${u.info.problem} ${TELL}`);
          if (!u || !looks?.count) throw new Error(`${f.path} has nothing to look at (${about(f)}). Use read.${u?.info.notes?.length ? ` ${u.info.notes.join(" ")}` : ""}`);
          const { from, to } = a.pages === undefined || a.pages === "" ? { from: 1, to: 1 } : pageRange(a.pages, looks.count, LOOKS, looks.kind === "picture" ? "file" : looks.kind);
          const pictures = await space.looks(u, Array.from({ length: to - from + 1 }, (_, i) => from + i), area, signal);
          const name = from === to ? `${looks.kind} ${from}` : `${looks.kind}s ${from} to ${to}`;
          const next = to < looks.count && !area ? ` Use pages="${to + 1}${to > from ? `-${Math.min(looks.count, to + to - from + 1)}` : ""}" for the next.` : "";
          return show(pictures, `, ${name} of ${looks.count}`, `${name.charAt(0).toUpperCase()}${name.slice(1)} of ${int(looks.count)} as ${from === to ? "a picture" : "pictures"}${area ? ", a part of it, larger" : ""}`, next && ` [${next.trim()}]`);
        }),
    ] : []),
    tool("search", "Search in files", "Find words in the files. Answers with the lines or places and the text around them. Ignores upper and lower case.",
      {
        query: str("What to look for"), path: str('Where: a folder, a file or a pattern such as "*.csv" (default: all files)'),
        mode: { type: "string", enum: MODES, description: "text: exactly these words (default). pattern: a regular expression, such as \"error|fatal\". hex: bytes in binary files, such as \"4d 5a\"" },
        skip: num("Hits to leave out, to get the next ones"),
      }, ["query"],
      async (a, signal) => {
        const query = typeof a.query === "string" ? a.query.slice(0, 500) : "";
        if (!query) throw new Error("query is required.");
        const mode: Mode = MODES.find((m) => m === a.mode) ?? "text";
        const skip = typeof a.skip === "number" && a.skip > 0 ? Math.floor(a.skip) : 0;
        const found = await space.search(a.path, { query, mode, skip, most: HITS }, signal);
        const view = { query, note: found.total ? `${words(found.total, "hit", "hits")} in ${words(found.files, "file", "files")}` : "Nothing found" };
        if (!found.total) return { text: mode === "text" && /[|*\\]|\[.*\]/.test(query) ? `Nothing found. This looked for exactly ${JSON.stringify(query)}. For alternatives such as error|fatal, use mode "pattern".` : "Nothing found.", view };
        if (!found.hits.length) return { text: `There are only ${words(found.total, "hit", "hits")}.`, view };
        const last = skip + found.hits.length;
        const more = last < found.total ? ` Use skip=${last} for the next.` : "";
        const which = skip || more ? `Hits ${skip + 1}-${last} of ${found.total}` : words(found.total, "hit", "hits");
        return { text: `${found.hits.map(hitLine).join("\n")}\n\n[${which}, in ${words(found.files, "file", "files")}.${more}]`, view };
      }),
    tool("write", "Write a file", "Write content to a file. Creates the file if it doesn't exist, overwrites if it does.",
      {
        path: str("Path to the file to write"),
        title: str("Its name for people, in a few words, such as \"Snake Game\" for snake_game.html. Leave out for plain notes and code, and to keep an existing file's title."),
        content: str("Content to write to the file"),
        versions: { type: "boolean", description: "Keep old versions of this file so the user can go back. true for things likely to be reworked, such as apps, pages and longer documents; false for simple or throwaway files. Leave out to keep an existing file's setting." },
      }, ["path", "content"],
      (a) => {
        const path = cleanPath(a.path);
        const old = space.files.get(path);
        const before = old && !old.upload ? space.text(old) : null;
        space.put(path, "write", a.content as string, typeof a.versions === "boolean" ? a.versions : null, cleanTitle(a.title));
        return { text: `Successfully wrote to ${path}`, view: { ...after(space.need(path)), created: before === null, ...(before === null ? {} : delta(before, a.content as string)) } };
      }),
    tool("edit", "Edit a file", "Edit a single file using exact text replacement. Every edits[].oldText must match a unique, non-overlapping region of the original file. If two changes affect the same block or nearby lines, merge them into one edit.",
      {
        path: str("Path to the file to edit"),
        edits: {
          type: "array", description: "One or more targeted replacements, each matched against the original file, not incrementally.",
          items: { type: "object", properties: { oldText: str("Exact text to replace. It must be unique in the file."), newText: str("Replacement text.") }, required: ["oldText", "newText"] },
        },
      }, ["path", "edits"],
      (a) => {
        const edits = a.edits as Edit[];
        if (!Array.isArray(edits) || edits.length === 0) throw new Error("Edit tool input is invalid. edits must contain at least one replacement.");
        const f = space.editable(cleanPath(a.path));
        const before = space.text(f);
        const now = applyEdits(before, edits, f.path);
        space.put(f.path, "edit", now, null);
        return { text: `Successfully replaced ${edits.length} block(s) in ${f.path}.`, view: { ...after(space.need(f.path)), edits: edits.length, ...delta(before, now) } };
      }, prepareEditArguments as AgentTool["prepareArguments"]),
    tool("move", "Move or rename a file", "Move or rename a file or folder.", { path: str("What to move"), to: str('Its new path, or a folder ending with "/"') }, ["path", "to"],
      (a) => {
        const from = cleanPath(typeof a.path === "string" ? a.path.trim().replace(/(?<=[^/])\/+$/, "") : a.path);
        const to = space.move(from, a.to);
        return { text: `Moved ${from} to ${to}.`, view: { path: from, to } };
      }),
    tool("copy", "Copy a file", "Copy a file. The copy can be edited, if it's text.", { path: str("The file to copy"), to: str('Path of the copy, or a folder ending with "/"') }, ["path", "to"],
      async (a) => {
        const from = cleanPath(a.path);
        space.need(from);
        const f = await space.copyText(from, a.to);
        const fixed = f.upload ? (isText(f.upload) ? ` It is too large to edit (over ${formatSize(LIMITS.edited)}).` : "") : "";
        return { text: `Copied ${from} to ${f.path}.${fixed}`, view: { ...after(f), path: from, to: f.path, ...kindOf(f) } };
      }),
    tool("delete", "Ask to delete a file", "Ask the user to delete a file or a folder. It stays until they approve.", { path: str("Path to the file or folder to delete") }, ["path"],
      (a) => {
        const row = space.ask(cleanPath(typeof a.path === "string" ? a.path.trim().replace(/(?<=[^/])\/+$/, "") : a.path));
        const f = space.files.get(row.path);
        return { text: `The user will be asked whether to delete ${row.path}${f ? "" : ` and the ${words(space.files.under(row.path).length, "file", "files")} in it`}. It stays until they approve.`, view: { path: row.path, ...(f ? { id: f.id } : { folder: space.files.under(row.path).length }) } };
      }),
  ];
}

export const FILE_TOOLS: ReadonlySet<string> = new Set(["read", "ls", "view", "search", "write", "edit", "move", "copy", "delete"]);

/** artifacts/tools.ts. */
export const ARTIFACT_TOOLS: ReadonlySet<string> = new Set(["publish_artifact", "list_artifacts", "open_artifact"]);

/** A call's arguments as the browser gets them: no file contents. */
export function shortArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
  if (ARTIFACT_TOOLS.has(name)) return Object.fromEntries(["path", "title", "query", "artifact"].flatMap((k) => (typeof args[k] === "string" ? [[k, args[k].slice(0, 200)]] : [])));
  if (!FILE_TOOLS.has(name)) return args;
  const out: Record<string, unknown> = {};
  for (const k of ["path", "to", "query"]) if (typeof args[k] === "string") out[k] = args[k].slice(0, 200);
  if (name === "write" && typeof args.content === "string") out.lines = countLines(args.content);
  if (name === "edit" && Array.isArray(args.edits)) out.edits = args.edits.length;
  return out;
}
