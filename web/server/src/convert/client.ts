// Reads documents through the converter, a closed container beside this one (web/convert, docs/web-documents.md). What it reads is
// anyone's file, so its answers are taken as if a stranger had written them: sizes, numbers and pictures are checked here, and
// of its words only those on the lists below ever become a sentence. Text and names are checked once more where they're kept
// (uploads/uploads.ts).

import { sniffImage } from "../images.ts";
import { type Area, type Documents, type DocumentText, type Look, type Source, NotNow, Unreadable } from "../uploads/documents.ts";

const MIB = 1024 * 1024;
export interface ConvertLimits {
  /** For the converter's answer, once it has the file. It ends each job by itself before that. */
  timeoutMs: number;
  /** Jobs at the same time, as many as the converter does; and how many can wait. */
  atOnce: number;
  waiting: number;
  /** Of these for one person. */
  each: number;
  answer: number;
  picture: number;
}
const LIMITS: ConvertLimits = { timeoutMs: 55_000, atOnce: 2, waiting: 60, each: 12, answer: 32 * MIB, picture: 5 * MIB };
/** The line of facts before the content. */
const HEAD = 2 * MIB;
const PARTS = 5000;

/** What it's asked about at all, by the label of the file's first bytes (files/kind.ts). */
const DOCUMENT = /^(PDF|Word document|Excel workbook|PowerPoint slides|Text document|Spreadsheet|Slides|E-book|Zip archive|Old Office document)$/;
/** Text that is easier to read when it's taken apart. When that fails it's still text. */
const TEXT = /^(Text document|Notebook|Mail)$/;
const PICTURE = /^(PNG|JPEG) picture$/;

const LABELS: Record<string, string> = {
  pdf: "PDF", word: "Word document", text: "Text document", rtf: "Text document", excel: "Excel workbook", sheet: "Spreadsheet", powerpoint: "PowerPoint slides", slides: "Slides",
  book: "E-book", notebook: "Notebook", mail: "Mail", zip: "Zip archive",
};
const UNITS = ["page", "sheet", "slide", "chapter", "file", "document"] as const;

const DOWN = "Documents can't be read right now. It's kept, and it's read as soon as that works again.";
/** Why a file can't be read. */
const TROUBLE: Record<string, string> = {
  password: "It's locked with a password. Upload it without one to have it read.",
  broken: "It's damaged or not complete, so it can't be read.",
  old: "It's in an older Office format that can't be read. Save it as .docx, .xlsx or .pptx and upload that.",
  drm: "This book is copy-protected, so it can't be read.",
  large: "It's too large to be read, or grows too large when it's unpacked.",
  late: "It took too long to read. A smaller part of it may work.",
  missing: "There is no page or picture with this number.",
  unshown: "This one can't be drawn as a picture.",
  busy: "Too many files are being read right now. Try again in a moment.",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
/** What isn't in the text, the most important first: only a few are shown. */
const NOTES: Array<[what: string, say: (n: number) => string]> = [
  ["scan", () => "It has no text, only pictures of its pages: look at them."],
  ["cut", () => "It's very long: only the first part could be read."],
  ["damaged", () => "Parts of it are damaged and left out."],
  ["pages", (n) => `The last ${plural(n, "page")} ${n === 1 ? "is" : "are"} left out.`],
  ["sheets", (n) => `The last ${plural(n, "sheet")} ${n === 1 ? "is" : "are"} left out.`],
  ["slides", (n) => `The last ${plural(n, "slide")} ${n === 1 ? "is" : "are"} left out.`],
  ["files", (n) => `${plural(n, "more file")} ${n === 1 ? "is" : "are"} left out.`],
  ["locked", (n) => `${plural(n, "file")} in it ${n === 1 ? "is" : "are"} locked with a password.`],
  ["unread", (n) => `${plural(n, "file")} in it couldn't be read.`],
  ["others", (n) => `${plural(n, "file")} in it ${n === 1 ? "is" : "are"} neither text nor a document.`],
  ["empty", (n) => `${plural(n, "page")} ${n === 1 ? "has" : "have"} no text: look at ${n === 1 ? "it" : "them"} as a picture.`],
  ["plain", () => "Only its words could be read, without headings and tables."],
  ["far", () => "Cells far away from the others are left out."],
  ["hidden", (n) => `${n} of them ${n === 1 ? "is" : "are"} hidden in the original.`],
  ["comments", () => "Comments are left out."],
  ["macros", () => "Macros are left out."],
  ["attached", (n) => `${plural(n, "attached file")} ${n === 1 ? "is" : "are"} named, but not read.`],
  ["pictures", (n) => `${plural(n, "picture")} in it can't be shown.`],
  ["looks", () => "Save it as PDF to see it exactly as it looks."],
];

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The converter said why it can't. */
class Refused extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}

export class Converter implements Documents {
  private running = 0;
  private readonly queue: Array<{ person: string; go: () => void }> = [];
  /** Whose jobs are running. */
  private readonly busy: string[] = [];
  private readonly limits: ConvertLimits;
  /** `url`: the converter's, such as http://convert:8492. */
  constructor(private readonly url: string, limits: Partial<ConvertLimits> = {}) {
    this.limits = { ...LIMITS, ...limits };
  }

  async read(source: Source, signal: AbortSignal): Promise<DocumentText | null> {
    const text = TEXT.test(source.label);
    if (!text && !DOCUMENT.test(source.label)) return null;
    try {
      const { facts, pieces, ms } = await this.ask("/read", source, signal);
      return document(facts, pieces, ms);
    } catch (err) {
      if (signal.aborted) throw err;
      if (text || (err instanceof Refused && err.why === "kind")) return null;
      throw unreadable(err);
    }
  }

  async pictures(source: Source, numbers: number[], area: Area | null, signal: AbortSignal): Promise<Look[]> {
    if (!DOCUMENT.test(source.label) && !PICTURE.test(source.label)) throw new Unreadable("Files of this kind can't be shown as pictures.");
    const q = new URLSearchParams(numbers.map((n): [string, string] => ["n", String(n)]));
    if (area) q.set("area", [area.x, area.y, area.width, area.height].map((v) => v.toFixed(5)).join(","));
    try {
      const { pieces } = await this.ask(`/view?${q}`, source, signal);
      if (pieces.length !== numbers.length) throw new Error("another number of pictures than asked for");
      return pieces.map((bytes, i) => {
        const kind = bytes.length <= this.limits.picture ? sniffImage(bytes) : null;
        if (!kind) throw new Error("something else than a picture");
        return { number: numbers[i]!, mime: kind.mime as Look["mime"], bytes };
      });
    } catch (err) {
      if (signal.aborted) throw err;
      throw unreadable(err);
    }
  }

  private async ask(path: string, { bytes: file, person = "" }: Source, signal: AbortSignal): Promise<{ facts: Record<string, unknown>; pieces: Uint8Array[]; ms: number }> {
    await this.turn(person, signal);
    try {
      const from = performance.now();
      const until = AbortSignal.any([signal, AbortSignal.timeout(this.limits.timeoutMs)]);
      const res = await fetch(this.url + path, { method: "POST", body: file, redirect: "error", signal: until });
      const all = await whole(res, this.limits.answer);
      const ms = performance.now() - from;
      const line = all.subarray(0, HEAD).indexOf(10);
      const end = line < 0 && !res.ok ? all.length : line;
      if (end < 0) throw new Error("an answer without its first line");
      const head: unknown = JSON.parse(new TextDecoder().decode(all.subarray(0, end)));
      if (!isRecord(head)) throw new Error("an answer of another shape");
      if (!res.ok) throw new Refused(typeof head.error === "string" ? head.error : "");
      if (!isRecord(head.facts) || !Array.isArray(head.sizes) || head.sizes.length > PARTS || !head.sizes.every(isCount)) throw new Error("an answer of another shape");
      let at = end + 1;
      const pieces = (head.sizes as number[]).map((n) => all.subarray(at, (at += n)));
      if (at !== all.length) throw new Error("an answer whose sizes don't add up");
      return { facts: head.facts, pieces, ms };
    } finally {
      this.busy.splice(this.busy.indexOf(person), 1);
      // Someone who has nothing running goes first, else whoever has waited longest. They take over the place.
      const at = this.queue.findIndex((w) => !this.busy.includes(w.person));
      const [next] = this.queue.splice(Math.max(at, 0), 1);
      if (next) next.go();
      else this.running--;
    }
  }

  private async turn(person: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    if (this.running < this.limits.atOnce) {
      this.running++;
      this.busy.push(person);
      return;
    }
    if (this.queue.length >= this.limits.waiting || this.queue.filter((w) => w.person === person).length >= this.limits.each) throw new Refused("busy");
    await new Promise<void>((go, stop) => {
      const mine = {
        person,
        go: () => {
          signal.removeEventListener("abort", left);
          this.busy.push(person);
          go();
        },
      };
      const left = () => {
        this.queue.splice(this.queue.indexOf(mine), 1);
        stop(signal.reason);
      };
      signal.addEventListener("abort", left, { once: true });
      this.queue.push(mine);
    });
  }
}

/** For the person and the model. What isn't on the list is our trouble: it goes to the log, without anything of the file. */
function unreadable(err: unknown): Unreadable {
  if (err instanceof Refused && Object.hasOwn(TROUBLE, err.why)) return new (err.why === "busy" ? NotNow : Unreadable)(TROUBLE[err.why]);
  const late = err instanceof Error && err.name === "TimeoutError";
  console.warn(`convert: ${late ? "no answer in time" : err instanceof Refused ? "it failed" : err instanceof Error ? err.message.slice(0, 200) : "unknown"}`);
  return late ? new Unreadable(TROUBLE.late) : new NotNow(DOWN);
}

async function whole(res: Response, most: number): Promise<Buffer> {
  const pieces: Uint8Array[] = [];
  let size = 0;
  if (res.body) for await (const p of res.body as unknown as AsyncIterable<Uint8Array>) {
    if ((size += p.length) > most) throw new Error("an answer that is too long");
    pieces.push(p);
  }
  return Buffer.concat(pieces);
}

function document(facts: Record<string, unknown>, pieces: Uint8Array[], ms: number): DocumentText {
  const unit = UNITS.find((u) => u === facts.unit);
  const names = facts.names;
  if (!unit || !Array.isArray(names) || names.length !== pieces.length) throw new Error("an answer of another shape");
  const decoder = new TextDecoder();
  const said = new Map<string, number>();
  for (const n of Array.isArray(facts.notes) ? facts.notes : []) if (isRecord(n) && typeof n.what === "string") said.set(n.what, isCount(n.n) ? n.n : 0);
  const looks = isRecord(facts.looks) && (facts.looks.kind === "page" || facts.looks.kind === "picture") && isCount(facts.looks.count) && facts.looks.count > 0 ? { kind: facts.looks.kind, count: facts.looks.count } as const : null;
  const programs = (Array.isArray(facts.by) ? facts.by : []).filter((p): p is string => typeof p === "string" && /^[a-z]{3,20}( \d{1,4}(\.\d{1,4}){0,2})?$/.test(p)).slice(0, 3);
  const label = typeof facts.kind === "string" && Object.hasOwn(LABELS, facts.kind) ? LABELS[facts.kind] : undefined;
  return {
    ...(label ? { label } : {}), unit, looks,
    parts: pieces.map((p, i) => ({ name: typeof names[i] === "string" ? names[i] : String(i + 1), text: decoder.decode(p) })),
    how: `Read ${programs.length ? `with ${programs.join(" and ")} ` : ""}in ${(Math.max(ms, 100) / 1000).toFixed(1)} s`,
    notes: NOTES.filter(([what]) => said.has(what)).map(([what, say]) => say(said.get(what)!)),
  };
}
