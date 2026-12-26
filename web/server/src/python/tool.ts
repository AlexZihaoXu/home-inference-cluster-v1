// The model's tool that runs Python (INF-20). The code gets nothing but the content of the files that the model names; what
// comes back has been checked by the client. The runner is described in docs/python.md.

import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { Bytes } from "../files/bytes.ts";
import { formatSize } from "../files/lines.ts";
import { partText } from "../files/parts.ts";
import { cleanPath } from "../files/paths.ts";
import type { FileSpace } from "../files/tools.ts";
import type { Picture, PythonView } from "../steps.ts";
import { HOW, MAX_FILE_BYTES, type Python, type PythonFile, type PythonResult, type Stage } from "./client.ts";

export const PYTHON_TOOL = "run_python";
/** A start that takes less than this isn't worth a word. */
const NOTICED_MS = 400;

const DESCRIPTION =
  "Run Python 3.14 to calculate, check numbers, work through data or plot it. Has numpy, pandas, sympy, matplotlib and Pillow. Not for what you can work out at a glance. " +
  "No files, no internet, nothing to install; each run starts empty and is stopped after 15 s. Print what you need; the last expression's value comes back too. The user sees every matplotlib figure, and Pillow images that are saved or the last value, as pictures to download.";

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
}

export function makePythonTool(o: PythonTool): AgentTool {
  type Details = { view?: PythonView; pictures?: Picture[]; stage?: Stage };
  return {
    name: PYTHON_TOOL, label: "Run Python", description: DESCRIPTION, executionMode: "sequential",
    parameters: {
      type: "object", required: ["code"],
      properties: {
        code: { type: "string", description: "The Python code" },
        files: { type: "array", items: { type: "string" }, description: 'Files of this chat that the code needs, such as ["uploads/a.csv"]. In the code, files["uploads/a.csv"] is the content: bytes that can also be read like an open file. Of documents it is their text; a spreadsheet gives each sheet as files["uploads/a.xlsx!Sheet1"], with tabs.' },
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
        const r = await o.python.run(o.person, code, given.files, { signal, onStage: (s) => stages.at(s) });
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
        const size = pictures.reduce((n, p) => n + p.size, 0);
        const seen = o.pictures && size <= o.room.left;
        if (seen) o.room.left -= size;
        return answer(textOf(r, notes, pictures.length, seen), { ...base, ...(sizes.length ? { pictures: sizes } : {}), ...(notes.length ? { notes } : {}) }, seen ? pictures : []);
      } catch (err) {
        const message = signal?.aborted ? "Operation aborted" : err instanceof Error ? err.message : String(err);
        return answer(message, { kind: "python", ended: "not run", error: message.slice(0, 300), how: HOW, ...(files.length ? { files } : {}) });
      } finally {
        stages.end();
      }
    },
  };
}

/** What the model reads. */
function textOf(r: PythonResult, notes: readonly string[], pictures: number, seen: boolean): string {
  const [it, them] = pictures === 1 ? ["it", "1 picture"] : ["them", `${pictures} pictures`];
  const shown = pictures ? [`${them}. The user sees ${it} above your answer and can download ${it} there, so don't link to a file.${seen ? "" : ` You can't see ${it}.`}`] : [];
  const parts = [r.output.replace(/\n+$/, ""), r.value ?? "", r.error ?? "", ...[...notes, ...shown].map((n) => `[${n}]`)].filter(Boolean);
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

/** Files that the code takes from `files` by a name that is one, for a model that forgot to say so. */
function named(code: string, space: FileSpace): string[] {
  const all = space.files.list().map((f) => f.path);
  return [...code.matchAll(/\bfiles\s*(?:\[|\.get\()\s*(["'])([^"'\n]{1,200})\1/g)].flatMap(([, , raw]) => {
    const name = raw!.split("!")[0]!;
    if (all.includes(name)) return [name];
    const same = all.filter((p) => p.split("/").pop() === name);
    return same.length === 1 ? same : [];
  });
}

/** The files by name: a text in UTF-8, of a document its text, anything else as it is. */
async function contents(space: FileSpace, names: readonly string[]): Promise<{ files: PythonFile[]; paths: string[] }> {
  const files: PythonFile[] = [], paths: string[] = [];
  let size = 0;
  const add = async (name: string, b: Bytes) => {
    size += b.size;
    if (size > MAX_FILE_BYTES) throw new Error(`${names.length === 1 ? `${names[0]} is` : "These files are together"} over ${formatSize(MAX_FILE_BYTES)}, the most that can be handed in. Use search or read for the part you need, and put it in the code.`);
    files.push({ name, content: await b.read(0, b.size) });
  };
  for (const name of new Set(names)) {
    // A sheet can be named too: the whole file goes in.
    const whole = name.includes("!") && !space.files.get(name) ? name.slice(0, name.indexOf("!")) : name;
    const f = space.need(cleanPath(whole));
    if (paths.includes(f.path)) continue;
    paths.push(f.path);
    const { original, text } = space.open(f);
    if (text?.parted?.unit === "sheet") {
      for (const [i, p] of text.parted.parts.entries()) await add(`${f.path}!${p.name}`, partText(text.bytes, text.index, text.parted, i).bytes);
    } else await add(f.path, text ? text.bytes : original);
  }
  return { files, paths };
}
