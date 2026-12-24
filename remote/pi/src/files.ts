// Images and other files that come with a message from HIC. The server only says which there are; they are fetched here, with the
// key, and saved in a folder that only the user can read. The message names them, so that pi can open them like any other file.

import { lstatSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { oneLine } from "./protocol.ts";

/** One that waits at the server. */
export interface Offer { id: string; name: string; type: string; size: number }
/** One that is on this computer now. */
export interface Saved { path: string; name: string; type: string; size: number }

/** Of one message, as the server takes them. */
const MOST = 20, BYTES = 30 * 1024 * 1024;
/** For all of a message; the server waits a bit longer. */
const FETCH_MS = 80_000;

const record = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {});
/** What the server offers, if all of it is right. */
export function offers(v: unknown): Offer[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > MOST) return undefined;
  const all: Offer[] = [];
  for (const { id, name, type, size } of v.map(record)) {
    if (typeof id !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(id) || typeof size !== "number" || !Number.isInteger(size) || size < 1) return undefined;
    all.push({ id, size, name: fileName(name), type: typeof type === "string" && /^[a-z]+\/[a-z0-9.+-]{1,80}$/.test(type) ? type : "application/octet-stream" });
  }
  return all.reduce((n, f) => n + f.size, 0) > BYTES ? undefined : all;
}

/** A name that is a file in every system, and nothing else: no folder, no device, nothing that a line can't show. */
export function fileName(v: unknown): string {
  const last = oneLine(v, 4000).split(/[\\/]/).pop()!.replace(/[<>:"|?*[\]]/g, "-").replace(/^[~\s]+|[.\s]+$/g, "");
  const dot = last.lastIndexOf("."), ext = dot > 0 && last.length - dot <= 13 ? last.slice(dot) : "";
  // 80 characters: some systems count bytes, and take 255.
  const stem = [...last.slice(0, last.length - ext.length)].slice(0, 80 - ext.length).join("");
  const name = `${stem}${ext}`;
  return name === "" || name === ext ? `file${ext}` : /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) ? `file-${name}` : name;
}

const FOLDER = /^hic-files-[A-Za-z0-9]{6}$/;
/** Fetches them all, or none: then it throws, and nothing is left behind. */
export async function fetchFiles(all: readonly Offer[], from: { address: string; key: string }, root = tmpdir()): Promise<Saved[]> {
  const signal = AbortSignal.timeout(FETCH_MS), got: Buffer[] = [];
  for (const f of all) {
    const r = await fetch(`${from.address}/v1/remote/files/${f.id}`, { headers: { authorization: `Bearer ${from.key}` }, redirect: "error", signal });
    if (!r.ok || !r.body) throw new Error("not there");
    const pieces: Uint8Array[] = [];
    let size = 0;
    for await (const p of r.body as unknown as AsyncIterable<Uint8Array>) {
      size += p.length;
      if (size > f.size) throw new Error("too long");
      pieces.push(p);
    }
    if (size !== f.size) throw new Error("too short");
    got.push(Buffer.concat(pieces));
  }
  const dir = mkdtempSync(join(root, "hic-files-"));
  try {
    const taken = new Set<string>();
    return all.map(({ name: want, type, size }, i) => {
      const dot = want.lastIndexOf("."), at = dot > 0 ? dot : want.length;
      let name = want;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${want.slice(0, at)} (${n})${want.slice(at)}`;
      taken.add(name.toLowerCase());
      const path = join(dir, name);
      writeFileSync(path, got[i]!, { mode: 0o600, flag: "wx" });
      return { path, name, type, size };
    });
  } catch (e) { drop(dir); throw Object.assign(new Error("not saved"), { disk: true, cause: e }); }
}
/** Takes one to the server, where a page waits for it. */
export async function giveFile(id: unknown, bytes: Buffer, to: { address: string; key: string }): Promise<void> {
  if (typeof id !== "string" || !/^[A-Za-z0-9]{1,64}$/.test(id)) throw new Error("no place for it");
  const r = await fetch(`${to.address}/v1/remote/files/${id}`, {
    method: "POST", headers: { authorization: `Bearer ${to.key}`, "content-type": "application/octet-stream" }, body: new Uint8Array(bytes), redirect: "error", signal: AbortSignal.timeout(FETCH_MS),
  });
  await r.body?.cancel();
  if (!r.ok) throw new Error("not taken");
}
const drop = (dir: string): void => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* it goes with the old ones */ } };

/** Those of a message that pi didn't take. */
export const dropFiles = (files: readonly Saved[]): void => { if (files[0]) drop(dirname(files[0].path)); };

/** Takes away the folders that are so old. */
export function clearFiles(olderMs: number, root = tmpdir()): void {
  try {
    for (const n of readdirSync(root)) {
      if (!FOLDER.test(n)) continue;
      const dir = join(root, n);
      try {
        const s = lstatSync(dir);
        if (!s.isDirectory() || (process.getuid && s.uid !== process.getuid())) continue;
        if (Date.now() - Math.max(s.mtimeMs, ...readdirSync(dir).map((f) => lstatSync(join(dir, f)).mtimeMs)) >= olderMs) drop(dir);
      } catch { /* somebody else's, or in use */ }
    }
  } catch { /* no such folder */ }
}

/** Those that go into the message itself, if the model can see. pi makes them smaller if it has to. */
export const isImage = (f: Pick<Saved, "type">): boolean => f.type === "image/png" || f.type === "image/jpeg";

const size = (n: number): string => (n < 1000 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1000)} KB` : `${(n / 1e6).toFixed(1)} MB`);
const HEAD = "[Files sent from HIC, saved on this computer:";
/** What the message says about them, at its end. */
export const note = (files: readonly Saved[]): string => `${HEAD}\n${files.map((f) => `- ${f.path} (${f.type}, ${size(f.size)})`).join("\n")}]`;
const NOTE = /(?:^|\n\n|\s)\[Files sent from HIC, saved on this computer:\n(?:- [^\n]+\n)*- [^\n]+\)\](?=$|\n\n\[Image)/;
/** A message as pi has it, up to the end of that: pi adds what it did to the images. */
export const upToNote = (text: string): string => { const m = NOTE.exec(text); return m ? text.slice(0, m.index + m[0].length) : text; };
/** A message as it was written in HIC. */
export const withoutNote = (text: string): string => { const m = NOTE.exec(text); return m ? text.slice(0, m.index).trimEnd() : text; };
