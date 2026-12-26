// The model's tool that runs Python (INF-20). The code gets nothing but the content of the files that the model names; what
// comes back has been checked by the client. What the code saves in out/ becomes files of the chat (INF-37). The runner is described in docs/python.md.

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Bytes } from "../files/bytes.ts";
import { about } from "../files/intro.ts";
import { formatSize } from "../files/lines.ts";
import { partText } from "../files/parts.ts";
import { cleanPath, freePath, madePath } from "../files/paths.ts";
import type { FileState, Upload } from "../files/state.ts";
import type { FileSpace } from "../files/tools.ts";
import type { Picture, PythonView } from "../steps.ts";
import { HOW, MAX_FILE_BYTES, type Python, type PythonFile, type PythonResult, type SavedFile, type Stage } from "./client.ts";

export const PYTHON_TOOL = "run_python";
/** A start that takes less than this isn't worth a word. */
const NOTICED_MS = 400;

const DESCRIPTION =
  "Run Python 3.14 to calculate, check numbers, work through data or plot it, and to make or change Excel, Word, PowerPoint, PDF and other files. Has numpy, pandas, sympy, matplotlib, Pillow, openpyxl, xlsxwriter, docx, pptx, pypdf and fpdf. Not for what you can work out at a glance. " +
  "No internet, nothing to install; each run starts empty and is stopped after 15 s. What the code saves in out/ becomes a file of this chat: the user gets a card to open and download it. Print what you need; the last expression's value comes back too. The user sees every matplotlib figure, and Pillow images that are saved or the last value, as pictures.";

export interface PythonTool {
  python: Python;
  space: FileSpace;
  person: string;
  /** The model can see pictures. */
  pictures: boolean;
  /** How many bytes of them this reply can still take. */
  room: { left: number };
  /** Stores one with the reply. */
  keep: (png: Uint8Array) => Promise<Picture>;
  /** The same for a file that isn't a text to work on. */
  keepFile: (path: string, bytes: Uint8Array, signal: AbortSignal) => Promise<Upload>;
}

export function makePythonTool(o: PythonTool): AgentTool {
  type Details = { view?: PythonView; pictures?: Picture[]; stage?: Stage; output?: string };
  return {
    name: PYTHON_TOOL, label: "Run Python", description: DESCRIPTION, executionMode: "sequential",
    parameters: {
      type: "object", required: ["code"],
      properties: {
        code: { type: "string", description: "The Python code" },
        files: { type: "array", items: { type: "string" }, description: 'Files of this chat that the code needs, such as ["uploads/a.csv"]. In the code each is there at its path: open("uploads/a.csv"), openpyxl.load_workbook("uploads/a.xlsx"). files["uploads/a.csv"] is its content, of a document its text; a spreadsheet gives each sheet as files["uploads/a.xlsx!Sheet1"], with tabs.' },
      },
    },
    async execute(_id, params, signal, onUpdate): Promise<AgentToolResult<Details>> {
      const args = params as { code?: unknown; files?: unknown };
      const names = (Array.isArray(args.files) ? args.files : typeof args.files === "string" && args.files ? [args.files] : []).map(String);
      const answer = (text: string, view: PythonView, pictures: Picture[] = []): AgentToolResult<Details> => ({
        content: [{ type: "text" as const, text }, ...pictures.map((p) => ({ type: "image" as const, data: `picture:${p.id}`, mimeType: p.mime }))],
        details: { view, ...(pictures.length ? { pictures } : {}) }, ...(view.ended !== "done" ? { isError: true } : {}),
      });
      const stages = new Stages((stage) => onUpdate?.({ content: [], details: { stage } }));
      let files: string[] = [];
      try {
        const code = typeof args.code === "string" ? args.code : "";
        if (!code.trim()) throw new Error("code is required.");
        const given = await contents(o.space, [...names, ...named(code, o.space)]);
        files = given.paths;
        const r = await o.python.run(o.person, code, given.files, { signal, onStage: (s) => stages.at(s), onOutput: (output) => onUpdate?.({ content: [], details: { output } }) });
        const base: PythonView = {
          kind: "python", ended: r.ended, ms: r.ms, how: HOW, ...(files.length ? { files } : {}), ...(r.output ? { output: r.output } : {}), ...(r.value !== undefined ? { value: r.value } : {}), ...(r.error !== undefined ? { error: r.error } : {}),
        };
        const notes = [...r.notes];
        // Of a run that failed they'd be half drawn, and the next one draws them again.
        const pictures: Picture[] = [];
        const sizes: NonNullable<PythonView["pictures"]> = [];
        for (const p of r.ended === "done" ? r.pictures : []) {
          try {
            const kept = await o.keep(p.bytes);
            pictures.push(kept);
            sizes.push({ id: kept.id, width: p.width, height: p.height });
          } catch (err) {
            notes.push(`A picture couldn't be kept: ${err instanceof Error ? err.message : "unknown"}`);
            break;
          }
        }
        const made: Made[] = r.ended === "done" ? await keepAll(o, r.files, notes, signal) : [];
        const size = pictures.reduce((n, p) => n + p.size, 0);
        const seen = o.pictures && size <= o.room.left;
        if (seen) o.room.left -= size;
        return answer(textOf(r, notes, pictures.length, seen, made), { ...base, ...(made.length ? { made: made.map(viewOf) } : {}), ...(sizes.length ? { pictures: sizes } : {}), ...(notes.length ? { notes } : {}) }, seen ? pictures : []);
      } catch (err) {
        const message = signal?.aborted ? "Operation aborted" : err instanceof Error ? err.message : String(err);
        return answer(message, { kind: "python", ended: "not run", error: message.slice(0, 300), how: HOW, ...(files.length ? { files } : {}) });
      } finally {
        stages.end();
      }
    },
  };
}

interface Made { file: FileState; created: boolean }
const viewOf = ({ file: f, created }: Made): NonNullable<PythonView["made"]>[number] => ({
  path: f.path, id: f.id, size: f.size, lines: f.lines, versions: f.versions, v: f.history.length, created, ...(f.title ? { title: f.title } : {}), ...(f.upload ? { upload: f.upload.id, label: f.upload.info.label, way: f.upload.info.way } : {}),
});

/** Makes what the code saved into files of the chat. The names are the code's own: `madePath` finds one for each. */
async function keepAll(o: PythonTool, files: readonly SavedFile[], notes: string[], signal?: AbortSignal): Promise<Made[]> {
  const made: Made[] = [];
  for (const f of files) {
    if (signal?.aborted) break;
    const path = freePath(madePath(f.name), (p) => made.some((m) => m.file.path === p));
    const created = !o.space.files.get(path);
    try {
      const file = await o.space.save(path, f.bytes, (p, bytes) => o.keepFile(p, bytes, signal ?? AbortSignal.timeout(60_000)));
      if (file) made.push({ file, created });
      else notes.push(`${path} is the same as before.`);
    } catch (err) {
      if (signal?.aborted) break;
      notes.push(`${path} couldn't be kept: ${(err instanceof Error ? err.message : "unknown").slice(0, 300)}`);
    }
  }
  return made;
}

/** What the model reads. */
function textOf(r: PythonResult, notes: readonly string[], pictures: number, seen: boolean, made: readonly Made[]): string {
  const [it, them] = pictures === 1 ? ["it", "1 picture"] : ["them", `${pictures} pictures`];
  const shown = pictures ? [`${them}. The user sees ${it} above your answer and can download ${it} there, so don't link to a file.${seen ? "" : ` You can't see ${it}.`}`] : [];
  const files = made.map(({ file: f, created }) => `${f.path} (${about(f)}) is ${created ? "a new file of this chat now" : f.versions ? `changed: version ${f.history.length}` : "changed"}.${f.upload?.info.problem ? ` ${f.upload.info.problem}` : ""}`);
  if (made.length) files.push(`The user has a card for ${made.length === 1 ? "it" : "each"} to open and download ${made.length === 1 ? "it" : "them"}.`);
  const parts = [r.output.replace(/\n+$/, ""), r.value ?? "", r.error ?? "", ...[...notes, ...shown, ...files].map((n) => `[${n}]`)].filter(Boolean);
  return parts.join("\n") || "(Nothing was printed.)";
}

/** Tells the stages that are worth a word: a warm process takes the code at once. */
class Stages {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private told: Stage | null = null;
  constructor(private readonly tell: (s: Stage) => void) {}
  at(s: Stage) {
    this.end();
    if (s === "waiting" || (s === "running" && this.told)) this.now(s);
    else if (s === "starting") this.timer = setTimeout(() => this.now(s), NOTICED_MS);
  }
  private now(s: Stage) {
    this.told = s;
    this.tell(s);
  }
  end() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Files that the code takes by a name or path that is one, for a model that forgot to say so. */
function named(code: string, space: FileSpace): string[] {
  const all = space.files.list().map((f) => f.path);
  const paths = all.filter((p) => code.includes(`"${p}"`) || code.includes(`'${p}'`));
  return [...paths, ...[...code.matchAll(/\bfiles\s*(?:\[|\.get\()\s*(["'])([^"'\n]{1,200})\1/g)].flatMap(([, , raw]) => {
    const name = raw!.split("!")[0]!;
    if (all.includes(name)) return [name];
    const same = all.filter((p) => p.split("/").pop() === name);
    return same.length === 1 ? same : [];
  })];
}

/** The files as they are, each at its path; and by name, for `files` in the code, a text in UTF-8 and of a document its text. */
async function contents(space: FileSpace, names: readonly string[]): Promise<{ files: PythonFile[]; paths: string[] }> {
  const files: PythonFile[] = [], paths: string[] = [];
  let size = 0;
  const add = async (name: string, b: Bytes, as?: PythonFile["as"]) => {
    size += b.size;
    if (size > MAX_FILE_BYTES) throw new Error(`${names.length === 1 ? `${names[0]} is` : "These files are together"} over ${formatSize(MAX_FILE_BYTES)}, the most that can be handed in. Use search or read for the part you need, and put it in the code.`);
    files.push({ name, content: await b.read(0, b.size), ...(as ? { as } : {}) });
  };
  for (const name of new Set(names)) {
    // A sheet can be named too: the whole file goes in.
    const whole = name.includes("!") && !space.files.get(name) ? name.slice(0, name.indexOf("!")) : name;
    const f = space.need(cleanPath(whole));
    if (paths.includes(f.path)) continue;
    paths.push(f.path);
    const { original, text } = space.open(f);
    // The same for both, unless the text was made from it.
    const apart = text !== null && f.upload?.info.apart === true;
    if (text?.parted?.unit === "sheet") {
      for (const [i, p] of text.parted.parts.entries()) await add(`${f.path}!${p.name}`, partText(text.bytes, text.index, text.parted, i).bytes, "text");
    } else if (apart) await add(f.path, text.bytes, "text");
    await add(f.path, original, apart ? "file" : undefined);
  }
  return { files, paths };
}
