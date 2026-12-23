// The model's file tools: read, write, edit, ls and delete, with the names, parameters and answers of pi's own
// (@earendil-works/pi-coding-agent 1.10.0, MIT; see ../../NOTICE). There's no disk behind them: a file is rows in
// the chat's database (state.ts), reached only through FileLog. Nothing in this folder may import a file system,
// a process or Bun's file functions; test/files.test.ts checks that.

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { FileView } from "../steps.ts";
import { delta } from "./delta.ts";
import { applyEdits, prepareEditArguments, type Edit } from "./edit-diff.ts";
import { byteLength, countLines, formatSize, readLines, READ_MAX_BYTES, READ_MAX_LINES } from "./lines.ts";
import { checkTextName, cleanPath } from "./paths.ts";
import { Files, versionOf, type FileOp, type FileRow, type FileState } from "./state.ts";
import { normalized } from "./unicode.ts";

export const LIMITS = {
  /** One file. */
  file: 256 * 1024,
  /** Files in a chat at one time. */
  files: 50,
  /** Everything stored for a chat, old states included. */
  stored: 64 * 1024 * 1024,
};
export type Limits = typeof LIMITS;

export interface NewChange { path: string; op: FileOp; content: string | null; versions: boolean | null; title?: string | null; ref: string | null }
/** The database, as far as the files need it. */
export interface FileLog {
  add(change: NewChange & { size: number; lines: number }): FileRow;
  content(id: string): string | null;
  /** Bytes stored for the chat, over all branches. */
  stored(): number;
}

/** The files at one point of the chat, and changing them there. */
export class FileSpace {
  constructor(readonly files: Files, private readonly log: FileLog, private readonly limits: Limits = LIMITS) {}

  need(path: string): FileState {
    const f = this.files.get(path);
    if (f) return f;
    const names = this.files.list().map((x) => x.path);
    const list = names.length ? ` Files in this chat: ${names.slice(0, 20).join(", ")}${names.length > 20 ? ", …" : ""}.` : " This chat has no files yet.";
    throw new Error(`File not found: ${path}.${list}`);
  }

  text(f: FileState): string {
    const c = this.log.content(f.id);
    if (c === null) throw new Error(`Could not read ${f.path}.`);
    return c;
  }

  /** Stores a new text; null when nothing changed. */
  put(path: string, op: "write" | "edit", content: string, versions: boolean | null, title: string | null = null): FileRow | null {
    if (/\u0000/.test(content)) throw new Error(`${path} can only hold text.`);
    content = content.toWellFormed();
    const size = byteLength(content);
    if (size > this.limits.file) throw new Error(`${path} would be ${formatSize(size)}, over the limit of ${formatSize(this.limits.file)} for one file. Make it shorter or split it into several files.`);
    const old = this.files.get(path);
    if (!old) {
      checkTextName(path);
      const list = this.files.list();
      if (list.length >= this.limits.files) throw new Error(`This chat already has ${this.limits.files} files, the most it can hold. Change an existing file, or ask to delete one first.`);
      const clash = list.find((f) => f.path.startsWith(`${path}/`) || path.startsWith(`${f.path}/`));
      if (clash) throw new Error(`${path} can't be made: ${clash.path.startsWith(`${path}/`) ? `there is a folder with that name (${clash.path})` : `${clash.path} is a file, not a folder`}.`);
    } else if (old.size === size && (versions === null || versions === old.versions) && (title === null || title === old.title) && !old.ask && this.text(old) === content) return null;
    if (this.log.stored() + size > this.limits.stored) throw new Error("The storage for this chat's files is full, so this change can't be saved. Tell the user to go on in a new chat.");
    return this.change({ path, op, content, versions, title, ref: null }, size, countLines(content));
  }

  /** Asks the user; nothing is removed here. */
  ask(path: string): FileRow {
    const f = this.need(path);
    return this.change({ path: f.path, op: "ask", content: null, versions: null, ref: null });
  }

  /** The user's own actions. */
  answer(path: string, ask: string, op: "delete" | "keep"): FileRow {
    const f = this.files.get(path);
    if (!f || f.ask !== ask) throw new Error("This question is no longer open.");
    return this.change({ path, op, content: null, versions: null, ref: ask });
  }
  restore(path: string, id: string): FileRow {
    const f = this.files.all.get(path);
    if (!f || versionOf(f, id) === 0) throw new Error("That version isn't here any more.");
    if (!f.deleted && f.id === id) throw new Error("That is the current version.");
    const content = this.log.content(id);
    if (content === null) throw new Error("That version isn't here any more.");
    if (this.log.stored() + byteLength(content) > this.limits.stored) throw new Error("The storage for this chat's files is full.");
    return this.change({ path, op: "restore", content, versions: null, ref: id }, byteLength(content), countLines(content));
  }

  private change(c: NewChange, size = 0, lines = 0): FileRow {
    const row = this.log.add({ ...c, size, lines });
    this.files.apply(row);
    return row;
  }
}

/** Entries of a folder, as pi's ls prints them: sorted, folders with a slash. */
export function listFolder(paths: readonly string[], folder: string): string[] {
  const out = new Set<string>();
  for (const p of paths) {
    if (folder && !p.startsWith(`${folder}/`)) continue;
    const rest = folder ? p.slice(folder.length + 1) : p;
    const i = rest.indexOf("/");
    out.add(i === -1 ? rest : rest.slice(0, i + 1));
  }
  return [...out].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/** One line, without what could make it look like something else; null for none. */
export function cleanTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  return [...normalized(raw, "NFC").toWellFormed().replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim()].slice(0, 80).join("").trim() || null;
}

const str = (description: string) => ({ type: "string", description });
const num = (description: string) => ({ type: "number", description });

export function makeFileTools(space: FileSpace): AgentTool[] {
  /** Runs a call; what goes wrong is told to the model, and shown shortly in the step. */
  const tool = (
    name: FileView["op"], label: string, description: string, properties: Record<string, object>, required: string[],
    run: (args: Record<string, unknown>) => { text: string; view: Partial<FileView> }, prepareArguments?: AgentTool["prepareArguments"],
  ): AgentTool => ({
    name, label, description, parameters: { type: "object", properties, required }, executionMode: "sequential", ...(prepareArguments ? { prepareArguments } : {}),
    async execute(_id, params, signal): Promise<AgentToolResult<{ view: FileView }>> {
      const args = params as Record<string, unknown>;
      const path = typeof args.path === "string" ? args.path.slice(0, 200) : "";
      const done = (text: string, view: Partial<FileView>, isError = false) =>
        ({ content: [{ type: "text" as const, text }], details: { view: { kind: "file" as const, op: name, path, ...view } }, ...(isError ? { isError: true } : {}) });
      try {
        if (signal?.aborted) throw new Error("Operation aborted");
        const { text, view } = run(args);
        return done(text, view);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return done(message, { error: message.slice(0, 300) }, true);
      }
    },
  });
  const after = (f: FileState): Partial<FileView> => ({ path: f.path, ...(f.title ? { title: f.title } : {}), id: f.id, size: f.size, lines: f.lines, versions: f.versions, v: f.history.length });

  return [
    tool("read", "Read a file", `Read the contents of a file. Output is truncated to ${READ_MAX_LINES} lines or ${READ_MAX_BYTES / 1024}KB. Use offset and limit for part of a long file.`,
      { path: str("Path to the file to read"), offset: num("Line number to start reading from (1-indexed)"), limit: num("Maximum number of lines to read") }, ["path"],
      (a) => {
        const f = space.need(cleanPath(a.path));
        return { text: readLines(space.text(f), a.offset as number | undefined, a.limit as number | undefined), view: { path: f.path, lines: f.lines } };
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
        const before = old ? space.text(old) : null;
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
        const f = space.need(cleanPath(a.path));
        const before = space.text(f);
        const now = applyEdits(before, edits, f.path);
        space.put(f.path, "edit", now, null);
        return { text: `Successfully replaced ${edits.length} block(s) in ${f.path}.`, view: { ...after(space.need(f.path)), edits: edits.length, ...delta(before, now) } };
      }, prepareEditArguments as AgentTool["prepareArguments"]),
    tool("ls", "List files", "List this chat's files, or those in a folder. Folders end with '/'.",
      { path: str("Folder to list (default: all top-level entries)"), limit: num("Maximum number of entries to return (default: 500)") }, [],
      (a) => {
        const raw = typeof a.path === "string" ? a.path.slice(0, 1000).trim().replace(/\/+$/, "") : "";
        const folder = raw === "" || raw === "." ? "" : cleanPath(raw);
        const paths = space.files.list().map((f) => f.path);
        const entries = listFolder(paths, folder);
        if (folder && entries.length === 0) throw new Error(paths.includes(folder) ? `Not a directory: ${folder}` : `Path not found: ${folder}`);
        const limit = Math.max(1, Math.floor(typeof a.limit === "number" ? a.limit : 500));
        const more = entries.length > limit ? `\n\n[${limit} entries limit reached. Use limit=${limit * 2} for more]` : "";
        return { text: entries.length ? entries.slice(0, limit).join("\n") + more : "(empty directory)", view: { path: folder } };
      }),
    tool("delete", "Ask to delete a file", "Ask the user to delete a file. It stays until they approve.", { path: str("Path to the file to delete") }, ["path"],
      (a) => {
        const row = space.ask(cleanPath(a.path));
        return { text: `The user will be asked whether to delete ${row.path}. It stays until they approve.`, view: { path: row.path, id: space.need(row.path).id } };
      }),
  ];
}

export const FILE_TOOLS: ReadonlySet<string> = new Set(["read", "write", "edit", "ls", "delete"]);

/** A call's arguments as the browser gets them: no file contents. */
export function shortArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
  if (!FILE_TOOLS.has(name)) return args;
  const out: Record<string, unknown> = {};
  if (typeof args.path === "string") out.path = args.path.slice(0, 200);
  if (name === "write" && typeof args.content === "string") out.lines = countLines(args.content);
  if (name === "edit" && Array.isArray(args.edits)) out.edits = args.edits.length;
  return out;
}
