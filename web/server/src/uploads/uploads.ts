// What people upload (INF-19): the original on the disk under a name of ours, in the folder of the images, and a row in
// `attachments` that says what it is. Its bytes are looked at once, as they come: is it text, how many lines. Nothing in it is
// opened, unpacked or run here.

import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { type AttachmentRow, newId, type Store } from "../db.ts";
import { type Bytes, decode, letterEnd, LineCounter } from "../files/bytes.ts";
import { binaryLabel, separatorOf, tableRows, textLabel } from "../files/kind.ts";
import { uploadName } from "../files/paths.ts";
import { type Encoding, Scanner } from "../files/scan.ts";
import { looksSecret } from "../files/secret.ts";
import type { Upload, UploadInfo } from "../files/state.ts";
import type { FileLog } from "../files/tools.ts";
import { HttpError, type Me } from "../http.ts";
import { Searches } from "./find.ts";

const MIB = 1024 * 1024;
export const UPLOAD_LIMITS = {
  /** One file. */
  file: 30 * MIB,
  /** Files of one message, images among them. */
  message: 20,
  /** All that one person has here, with what was made from it. */
  person: 1024 * MIB,
  /** Uploaded, but not sent yet (after an hour they are removed). */
  waiting: 60,
};
/** What is kept with the row of how a text begins. */
const HEAD = 16 * 1024;
const ENCODINGS: Record<Encoding, string> = { "utf-8": "UTF-8", "utf-16le": "UTF-16", "utf-16be": "UTF-16", "windows-1252": "Windows-1252" };

export const uploadOf = (a: AttachmentRow): Upload => ({ id: a.id, message_id: a.message_id, path: a.name ?? a.id, mime: a.mime, size: a.size, info: JSON.parse(a.info ?? "null") ?? { way: "picture", label: "Picture" }, created_at: a.created_at });
export const pictureInfo = (mime: string): UploadInfo => ({ way: "picture", label: mime === "image/png" ? "PNG picture" : "JPEG picture" });

export class Uploads {
  private readonly searches = new Searches();
  constructor(private readonly store: Store, private readonly dir: string, private readonly limits = UPLOAD_LIMITS) {}

  bytes(file: string): Bytes {
    const f = Bun.file(join(this.dir, file));
    return { size: f.size, read: async (from, to) => (to > from ? new Uint8Array(await f.slice(from, to).arrayBuffer()) : new Uint8Array(0)) };
  }

  /** What was uploaded, for the files of this person's chat. */
  forUser(userId: string): Pick<FileLog, "original" | "text" | "search"> {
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
      search: (files, query, signal) => this.searches.run({
        query,
        files: files.map(({ path, content, upload: u }) => {
          if (!u) return { path, content };
          const text = u.info.way === "text" && query.mode !== "hex";
          return { path, file: join(this.dir, text ? textFile(u) : row(u).file), binary: !text };
        }),
      }, signal),
    };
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
      const seen = scanner.end();
      const parts: AttachmentRow[] = [];
      const row: AttachmentRow = { id, user_id: me.user.id, chat_id: null, message_id: null, mime: "application/octet-stream", size, file, created_at: Date.now(), position: 0, name, info: null, parent_id: null, part: null };
      let info: UploadInfo;
      if (!seen.encoding) info = { way: "binary", label: binaryLabel(seen.first, name) };
      else {
        info = { way: "text", label: textLabel(name), how: `Text in ${ENCODINGS[seen.encoding]}` };
        let text = file;
        if (seen.index && !seen.oldMac) info.index = seen.index;
        else {
          text = `${newId()}.bin`;
          made.push(text);
          Object.assign(info, { apart: true, ...(await this.toUtf8(file, text, seen.encoding)) });
          parts.push({ ...row, id: newId(), size: info.textSize!, file: text, name: null, parent_id: id, part: "text" });
        }
        const head = await this.bytes(text).read(0, HEAD + 4);
        info.head = decode(head.subarray(0, head.length <= HEAD ? head.length : letterEnd(head, HEAD))).replace(/^\uFEFF/, "");
        const separator = separatorOf(name, info.head);
        if (separator) info.columns = tableRows(info.head, separator, 1)[0]?.length;
      }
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
