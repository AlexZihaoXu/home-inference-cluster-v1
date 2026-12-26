// What people upload (INF-19): the original on the disk under a name of ours, in the folder of the images, and a row in
// `attachments` that says what it is. Its bytes are looked at once, as they come: is it text, how many lines. Nothing in it is
// opened, unpacked or run here.

import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { type AttachmentRow, newId, type Store } from "../db.ts";
import { type Bytes, decode, letterEnd, LineCounter } from "../files/bytes.ts";
import { binaryLabel, separatorOf, tableRows, textLabel } from "../files/kind.ts";
import { uploadName } from "../files/paths.ts";
import { type Encoding, type Scanned, Scanner } from "../files/scan.ts";
import { looksSecret } from "../files/secret.ts";
import type { PartPlace, Unit } from "../files/parts.ts";
import type { Upload, UploadInfo } from "../files/state.ts";
import type { FileLog } from "../files/tools.ts";
import { HttpError, type Me } from "../http.ts";
import { sniffImage } from "../images.ts";
import { MAX_PIXELS, readImage } from "../photos/image.ts";
import type { Picture } from "../steps.ts";
import { type Area, type Documents, type DocumentText, NotNow, Unreadable } from "./documents.ts";
import { Searches } from "./find.ts";

const MIB = 1024 * 1024;
export const UPLOAD_LIMITS = {
  /** One file. */
  file: 30 * MIB,
  /** Files of one message, images among them. */
  message: 20,
  /** All that one person has here, with what was made from it. */
  person: 1024 * MIB,
  /** The text of a document. */
  text: 40 * MIB,
  /** Its pages, sheets, … */
  parts: 5000,
  /** A picture of a page. */
  look: 5 * MIB,
  /** Uploaded, but not sent yet (after an hour they are removed). */
  waiting: 60,
};
/** What is kept with the row of how a text begins. */
const HEAD = 16 * 1024;
/** Of a file that a run made: as large as the pictures that people send, and how long reading it may keep the reply waiting. */
const PICTURE = 10 * MIB;
const MADE_MS = 20_000;
const ENCODINGS: Record<Encoding, string> = { "utf-8": "UTF-8", "utf-16le": "UTF-16", "utf-16be": "UTF-16", "windows-1252": "Windows-1252" };

/** `part` of a file that a run of Python made. It belongs to the reply, and nothing is above it. */
export const MADE = "made";

export const uploadOf = (a: AttachmentRow): Upload => ({ id: a.id, message_id: a.message_id, path: a.name ?? a.id, mime: a.mime, size: a.size, info: JSON.parse(a.info ?? "null") ?? { way: "picture", label: "Picture" }, ...(a.part === MADE ? { made: true } : {}), created_at: a.created_at });
export const pictureInfo = (mime: string): UploadInfo => ({ way: "picture", label: mime === "image/png" ? "PNG picture" : "JPEG picture" });

const UNITS: readonly Unit[] = ["page", "sheet", "slide", "chapter", "file", "document"];
/** One line of plain words. */
const words = (v: unknown, most: number) => String(v ?? "").toWellFormed().replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim().slice(0, most).toWellFormed();

/** Turns what a reader says into what is kept: the parts one after the other, and where each begins. */
export function checkDocument(d: DocumentText, label: string, limits = UPLOAD_LIMITS): { info: UploadInfo; text: string } {
  if (!UNITS.includes(d.unit) || !Array.isArray(d.parts) || !d.parts.length) throw new Unreadable("Nothing could be read in it.");
  const cut = d.parts.length > limits.parts;
  const names = new Set<string>();
  /** How far the numbers of a name have come: thousands of parts can have the same one. */
  const numbers = new Map<string, number>();
  const places: PartPlace[] = [];
  const texts: string[] = [];
  let [at, line, over] = [0, 1, cut];
  for (const [i, p] of d.parts.slice(0, limits.parts).entries()) {
    let text = String(p?.text ?? "").toWellFormed().replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
    let end = text.length;
    while (end > 0 && text.charCodeAt(end - 1) === 10) end--;
    text = text.slice(0, end);
    const size = Buffer.byteLength(text, "utf-8");
    if (at + size > limits.text) {
      over = true;
      break;
    }
    let name = words(p?.name, 100) || String(i + 1);
    if (names.has(name.toLowerCase())) {
      const stem = name.replace(/ \(\d+\)$/, "");
      let n = numbers.get(stem.toLowerCase()) ?? 2;
      do name = `${stem} (${n++})`;
      while (names.has(name.toLowerCase()));
      numbers.set(stem.toLowerCase(), n);
    }
    names.add(name.toLowerCase());
    let [lines, columns] = [1, 1];
    for (let k = text.indexOf("\n"); k !== -1; k = text.indexOf("\n", k + 1)) lines++;
    if (d.unit === "sheet") {
      let run = 1;
      for (let k = 0; k < text.length; k++) {
        const c = text.charCodeAt(k);
        if (c === 9) columns = Math.max(columns, ++run);
        else if (c === 10) run = 1;
      }
    }
    places.push({ name, at, line, ...(d.unit === "sheet" ? { columns: text ? columns : 0 } : {}) });
    texts.push(text);
    at += size + 1;
    line += lines;
  }
  if (!places.length) throw new Unreadable("Its text is too long to read.");
  const text = texts.join("\n");
  const lines = new LineCounter();
  lines.add(Buffer.from(text, "utf-8"));
  const count = Number(d.looks?.count);
  const looks = d.looks && ["page", "slide", "picture"].includes(d.looks.kind) && count >= 1 ? { kind: d.looks.kind, count: Math.min(100_000, Math.floor(count)) } : undefined;
  const notes = [...(Array.isArray(d.notes) ? d.notes : []).slice(0, 5).map((n) => words(n, 200)).filter(Boolean), ...(over ? ["It's very long: only the first part could be read."] : [])];
  const start = text.slice(0, 20_000).replace(/\n{3,}/g, "\n\n").trim();
  return {
    text,
    info: {
      way: "document", label: words(d.label, 40) || label, how: words(d.how, 120), index: lines.index, apart: true, textSize: Buffer.byteLength(text, "utf-8"),
      unit: d.unit, parts: places, ...(looks ? { looks } : {}), ...(notes.length ? { notes } : {}), head: start.slice(0, HEAD).toWellFormed(),
    },
  };
}

export class Uploads {
  private readonly searches = new Searches();
  constructor(private readonly store: Store, private readonly dir: string, private readonly documents: Documents, private readonly limits = UPLOAD_LIMITS) {}

  bytes(file: string): Bytes {
    const f = Bun.file(join(this.dir, file));
    return { size: f.size, read: async (from, to) => (to > from ? new Uint8Array(await f.slice(from, to).arrayBuffer()) : new Uint8Array(0)) };
  }

  /** What was uploaded, for the files of this person's chat. */
  forUser(userId: string): Pick<FileLog, "original" | "text" | "search" | "looks"> {
    const row = (u: Upload) => {
      const a = this.store.getAttachment(u.id, userId);
      if (!a) throw new Error(`Could not read ${u.path}.`);
      return a;
    };
    const textFile = (u: Upload) => {
      const a = row(u);
      return (u.info.apart ? (this.store.partOf(a.id, "text") ?? a) : a).file;
    };
    return {
      original: (u) => this.bytes(row(u).file),
      text: (u) => this.bytes(textFile(u)),
      looks: (u, numbers, area, signal) => this.looks(u, numbers, area, userId, signal),
      search: (files, query, signal) => this.searches.run({
        query,
        files: files.map(({ path, content, upload: u }) => {
          if (!u) return { path, content };
          const text = u.info.index !== undefined && query.mode !== "hex";
          return { path, file: join(this.dir, text ? textFile(u) : row(u).file), binary: !text, ...(text && u.info.unit ? { places: { unit: u.info.unit, parts: u.info.parts! } } : {}) };
        }),
      }, signal),
    };
  }

  /** Pages as pictures. Each is made once and kept with the file. */
  async looks(u: Upload, numbers: number[], area: Area | null, userId: string, signal?: AbortSignal): Promise<Picture[]> {
    const a = this.store.getAttachment(u.id, userId);
    if (!a) throw new Error(`Could not read ${u.path}.`);
    const part = (n: number) => `look ${n}${area ? ` ${[area.x, area.y, area.width, area.height].map((v) => Math.round(v * 1000)).join(" ")}` : ""}`;
    const have = new Map(numbers.map((n) => [n, this.store.partOf(a.id, part(n))]));
    const missing = numbers.filter((n) => !have.get(n));
    if (missing.length) {
      const until = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
      const made = await this.documents.pictures({ bytes: Bun.file(join(this.dir, a.file)), name: u.path.split("/").pop()!, label: u.info.label, person: userId }, missing, area, until).catch((err: unknown) => {
        if (signal?.aborted) throw new Error("Operation aborted");
        if (err instanceof Unreadable) throw err;
        console.error("uploads: making a picture failed:", err instanceof Error ? err.message.slice(0, 200) : "unknown");
        throw new Error("The pictures couldn't be made. Use read for the text.");
      });
      if (this.store.attachmentUse(userId).bytes + made.reduce((n, p) => n + p.bytes.length, 0) > this.limits.person) throw new Error("There is no room for more pictures: the user's files take up all the space they have. Use read for the text.");
      for (const n of missing) {
        const p = made.find((m) => m.number === n);
        const kind = p && p.bytes.length <= this.limits.look ? sniffImage(p.bytes) : null;
        if (!kind) throw new Error("The pictures couldn't be made. Use read for the text.");
        const file = `${newId()}.${kind.ext}`;
        await Bun.write(join(this.dir, file), p!.bytes);
        // The chat may be gone by now, or someone else asked for the same page.
        const now = this.store.getAttachment(a.id, userId);
        const same = now && this.store.partOf(a.id, part(n));
        const row: AttachmentRow = { id: newId(), user_id: userId, chat_id: now?.chat_id ?? null, message_id: now?.message_id ?? null, mime: kind.mime, size: p!.bytes.length, file, created_at: Date.now(), position: 0, name: null, info: null, parent_id: a.id, part: part(n) };
        if (now && !same) this.store.insertAttachment(row);
        else this.remove([file]);
        if (!now) throw new Error(`Could not read ${u.path}.`);
        have.set(n, same || row);
      }
    }
    return numbers.map((n) => ({ id: have.get(n)!.id, mime: have.get(n)!.mime, size: have.get(n)!.size }));
  }

  /** A picture that a tool made for a reply: it goes with that message, like what a person sent with theirs. */
  async keepPicture(png: Uint8Array, userId: string, messageId: string): Promise<Picture> {
    if (this.store.attachmentUse(userId).bytes + png.length > this.limits.person) throw new Error("the storage for files is full");
    const id = newId();
    const file = `${id}.png`;
    await Bun.write(join(this.dir, file), png);
    // The chat may be gone by now.
    const m = this.store.getMessage(messageId);
    if (!m) {
      this.remove([file]);
      throw new Error("the chat is gone");
    }
    this.store.insertAttachment({ id, user_id: userId, chat_id: m.chat_id, message_id: messageId, mime: "image/png", size: png.length, file, created_at: Date.now(), position: 0 });
    return { id, mime: "image/png", size: png.length };
  }

  /** Whether there is room for one more of this size. */
  checkRoom(userId: string, size: number) {
    const { bytes, waiting } = this.store.attachmentUse(userId);
    if (waiting >= this.limits.waiting) throw new HttpError(429, "Too many files are waiting to be sent. Send or remove some first.");
    if (bytes + size > this.limits.person) throw new HttpError(413, `Your files take ${Math.round(this.limits.person / MIB / 1024)} GB already, the most there is room for. Delete some old chats with files first.`);
  }

  /** Takes the body of a request as a file. */
  async receive(req: Request, rawName: string, me: Me): Promise<{ row: AttachmentRow; upload: Upload; secret: boolean }> {
    const most = `${this.limits.file / MIB} MB`;
    const tooLarge = () => new HttpError(413, `This file is too large: the most is ${most}.`);
    const said = Number(req.headers.get("content-length") ?? "0");
    if (said > this.limits.file) throw tooLarge();
    this.checkRoom(me.user.id, said);
    const name = uploadName(rawName);
    const id = newId();
    const file = `${id}.bin`;
    const made: string[] = [file];
    const scanner = new Scanner();
    let size = 0;
    try {
      const out = Bun.file(join(this.dir, file)).writer();
      try {
        if (req.body) for await (const p of req.body as unknown as AsyncIterable<Uint8Array>) {
          size += p.length;
          if (size > this.limits.file) throw tooLarge();
          for (let i = 0; i < p.length; i += MIB) {
            const part = p.subarray(i, i + MIB);
            scanner.add(part);
            out.write(part);
            await out.flush();
          }
        }
      } finally {
        await out.end();
      }
      if (!size) throw new HttpError(400, "This file is empty.");
      const row: AttachmentRow = { id, user_id: me.user.id, chat_id: null, message_id: null, mime: "application/octet-stream", size, file, created_at: Date.now(), position: 0, name, info: null, parent_id: null, part: null };
      const { info, parts } = await this.lookInto(row, name, scanner.end(), made, req.signal);
      row.info = JSON.stringify(info);
      me.check();
      this.checkRoom(me.user.id, size);
      this.store.db.transaction(() => {
        for (const r of [row, ...parts]) this.store.insertAttachment(r);
      })();
      return { row, upload: uploadOf(row), secret: info.way === "text" && looksSecret(name, info.head, ["Settings", "YAML", "TOML", "JSON"].includes(info.label)) };
    } catch (err) {
      this.remove(made);
      throw err;
    }
  }

  /** What a file that has just come is, with the text that was made of it as a row of its own. `made`: files written here. */
  private async lookInto(row: AttachmentRow, name: string, seen: Scanned, made: string[], signal: AbortSignal, ms?: number): Promise<{ info: UploadInfo; parts: AttachmentRow[] }> {
    const { id, file } = row;
    const parts: AttachmentRow[] = [];
    const starts = (s: string) => Buffer.from(seen.first.subarray(0, s.length)).toString("latin1") === s;
    let info: UploadInfo;
    const label = seen.encoding && !starts("%PDF-") ? (starts("{\\rtf") ? "Text document" : textLabel(name)) : binaryLabel(seen.first, name);
    // Some are written as text, but not to be read like that.
    const plain = seen.encoding !== null && !starts("%PDF-");
    const read = !plain || ["Text document", "Notebook", "Mail"].includes(label) ? await this.document(file, name, label, row.user_id, signal, ms) : null;
    if (read?.text !== undefined) {
      const text = `${newId()}.bin`;
      made.push(text);
      await Bun.write(join(this.dir, text), read.text);
      info = { ...read.info, ...(seen.encoding === "utf-8" && plain ? { plain: true } : {}) };
      parts.push({ ...row, id: newId(), size: info.textSize!, file: text, name: null, parent_id: id, part: "text" });
    } else if (read && !plain) info = read.info;
    else {
      info = { way: "text", label, how: `Text in ${ENCODINGS[seen.encoding!]}` };
      let text = file;
      if (seen.index && !seen.oldMac) info.index = seen.index;
      else {
        text = `${newId()}.bin`;
        made.push(text);
        Object.assign(info, { apart: true, ...(await this.toUtf8(file, text, seen.encoding!)) });
        parts.push({ ...row, id: newId(), size: info.textSize!, file: text, name: null, parent_id: id, part: "text" });
      }
      const head = await this.bytes(text).read(0, HEAD + 4);
      info.head = decode(head.subarray(0, head.length <= HEAD ? head.length : letterEnd(head, HEAD))).replace(/^\uFEFF/, "");
      const separator = separatorOf(name, info.head);
      if (separator) info.columns = tableRows(info.head, separator, 1)[0]?.length;
    }
    return { info, parts };
  }

  /** Something that a run of Python made for a reply (python/tool.ts): looked at like an upload, and it goes with that message. */
  async keepMade(path: string, bytes: Uint8Array, userId: string, messageId: string, signal: AbortSignal): Promise<Upload> {
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!bytes.length) throw new Error("it is empty");
    if (bytes.length > this.limits.file) throw new Error(`it is over ${this.limits.file / MIB} MB`);
    const room = (size: number) => {
      if (this.store.attachmentUse(userId).bytes + size > this.limits.person) throw new Error("the user's files take up all the space they have");
    };
    room(bytes.length);
    // As a picture only what a browser and the model can take: a small file can hold a huge one.
    const kind = sniffImage(bytes), size = kind && readImage(bytes);
    const picture = kind && size && size.width * size.height <= MAX_PIXELS && bytes.length <= PICTURE ? kind : null;
    const id = newId();
    const file = `${id}.${picture ? picture.ext : "bin"}`;
    const made = [file];
    try {
      await Bun.write(join(this.dir, file), bytes);
      const row: AttachmentRow = { id, user_id: userId, chat_id: null, message_id: messageId, mime: picture?.mime ?? "application/octet-stream", size: bytes.length, file, created_at: Date.now(), position: 0, name: path, info: null, parent_id: null, part: MADE };
      const scanner = new Scanner();
      for (let i = 0; i < bytes.length && !picture; i += MIB) scanner.add(bytes.subarray(i, i + MIB));
      const { info, parts } = picture ? { info: pictureInfo(picture.mime), parts: [] } : kind ? { info: { way: "binary" as const, label: pictureInfo(kind.mime).label }, parts: [] }
        : await this.lookInto(row, name, scanner.end(), made, signal, MADE_MS);
      if (signal.aborted) throw new Error("Operation aborted");
      row.info = JSON.stringify(info);
      room([row, ...parts].reduce((n, r) => n + r.size, 0));
      this.store.db.transaction(() => {
        // The chat may be gone by now.
        const chat = this.store.getMessage(messageId)?.chat_id;
        if (!chat) throw new Error("the chat is gone");
        for (const r of [row, ...parts]) this.store.insertAttachment({ ...r, chat_id: chat });
      })();
      return uploadOf(row);
    } catch (err) {
      this.remove(made);
      throw err;
    }
  }

  /** What a file that isn't text says. What comes back is checked like anything from outside. */
  private async document(file: string, name: string, label: string, person: string, signal: AbortSignal, ms = 60_000): Promise<{ info: UploadInfo; text?: string }> {
    let read: DocumentText | null;
    try {
      read = await this.documents.read({ bytes: Bun.file(join(this.dir, file)), name, label, person }, AbortSignal.any([signal, AbortSignal.timeout(ms)]));
    } catch (err) {
      if (signal.aborted) throw err;
      if (!(err instanceof Unreadable)) console.error("uploads: reading a document failed:", err instanceof Error ? err.message.slice(0, 200) : "unknown");
      return { info: { way: "binary", label, problem: err instanceof Unreadable ? words(err.message, 300) : "It couldn't be read, only kept.", ...(err instanceof NotNow ? { again: true } : {}) } };
    }
    if (!read) return { info: { way: "binary", label } };
    try {
      return checkDocument(read, label, this.limits);
    } catch (err) {
      return { info: { way: "binary", label, problem: err instanceof Unreadable ? err.message : "It couldn't be read, only kept." } };
    }
  }

  private busyAgain = false;
  /** Reads what couldn't be read when it came, because nothing that reads documents was there or it was down. */
  async readAgain(signal: AbortSignal): Promise<void> {
    if (this.busyAgain) return;
    this.busyAgain = true;
    try {
      let failed = 0;
      for (const { id, user_id } of this.store.unreadAttachments()) {
        const a = this.store.getAttachment(id, user_id);
        const old = a && uploadOf(a).info;
        // (Those from before `again` was kept have only the words.)
        if (!a || old?.way !== "binary" || !(old.again || old.problem?.endsWith("can't be read yet, only kept."))) continue;
        const read = await this.document(a.file, a.name!.split("/").pop()!, old.label, user_id, signal);
        if (read.info.again) {
          if (++failed >= 3) break; // it's down: later
          continue;
        }
        failed = 0;
        const file = read.text === undefined ? null : `${newId()}.bin`;
        if (file) await Bun.write(join(this.dir, file), read.text!);
        // It may have been sent, or deleted, in the meantime.
        const kept = this.store.db.transaction(() => {
          const now = this.store.getAttachment(id, user_id);
          if (!now) return false;
          this.store.setAttachmentInfo(id, JSON.stringify(read.info));
          if (file) this.store.insertAttachment({ ...now, id: newId(), mime: "application/octet-stream", size: read.info.textSize!, file, created_at: Date.now(), position: 0, name: null, info: null, parent_id: id, part: "text" });
          return true;
        })();
        if (!kept && file) this.remove([file]);
      }
    } catch (err) {
      if (!signal.aborted) console.error("uploads: reading again failed:", err instanceof Error ? err.message.slice(0, 200) : "unknown");
    } finally {
      this.busyAgain = false;
    }
  }

  /** The text of a file in another encoding, as one of its own. */
  private async toUtf8(from: string, to: string, encoding: Encoding): Promise<Pick<UploadInfo, "index" | "textSize">> {
    const lines = new LineCounter();
    const decoder = new TextDecoder(encoding);
    const source = this.bytes(from);
    const out = Bun.file(join(this.dir, to)).writer();
    let [size, held] = [0, ""];
    try {
      for (let at = 0; at < source.size; at += MIB) {
        const last = at + MIB >= source.size;
        let s = held + decoder.decode(await source.read(at, at + MIB), { stream: !last });
        held = !last && s.endsWith("\r") ? "\r" : ""; // its "\n" may come with the next piece
        s = s.slice(0, s.length - held.length).replace(/\r\n?/g, "\n").replace(/\u0000/g, "\uFFFD");
        const p = Buffer.from(s, "utf-8");
        lines.add(p);
        size += p.length;
        out.write(p);
        await out.flush();
      }
    } finally {
      await out.end();
    }
    return { index: lines.index, textSize: size };
  }

  remove(files: readonly string[]) {
    for (const f of files) {
      try {
        unlinkSync(join(this.dir, f));
      } catch {
        // already gone
      }
    }
  }
}
