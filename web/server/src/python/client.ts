// Runs Python for the chat, in the container beside this one (web/python, docs/python.md). The code is a model's, or anyone's
// through it, so whatever comes back is taken for text and pictures of a certain size and nothing more: it's checked and cut
// here again, however well the runner behaves.

import { READ_MAX_BYTES, READ_MAX_LINES } from "../files/lines.ts";
import { sniffImage } from "../images.ts";
import { Turns } from "./turns.ts";

const MIB = 1024 * 1024;
export const MAX_CODE = 200_000;
export const MAX_FILES = 100;
/** All files of one run together: one that was uploaded can be 30 MB. The runner takes a little more than that and the code. */
export const MAX_FILE_BYTES = 32 * MIB;
/** What one run can save for the chat: files, and bytes of them together. (box.py stops there, too.) */
export const MAX_SAVED = 10;
export const MAX_SAVED_BYTES = 30 * MIB;
const MAX_NAME = 1000;
export const MAX_PICTURES = 4;
const MAX_PICTURE = 4 * MIB;
/** The runner makes them at most 1600 wide or high. */
const MAX_SIDE = 2000;
/** One line of the answer: a picture or a piece of a file, as base64. And all of it. */
const MAX_LINE = 6 * MIB;
const MAX_ANSWER = 64 * MIB;

/** What a run is doing, for the page. From the queue here and the runner's own process, never from what the code says. */
export type Stage = "waiting" | "starting" | "running" | "done" | "stopped";
/** Why it ended. error: the code raised one. broken: the runner's trouble, not the code's. */
export type Ended = "done" | "error" | "time" | "memory" | "output" | "broken";

export interface PythonPicture {
  bytes: Uint8Array;
  width: number;
  height: number;
}
export interface PythonFile {
  name: string;
  content: string | Uint8Array;
  /** text: only under this name in `files`. file: only as a file at this path. Neither: both. */
  as?: "text" | "file";
}
/** What the code saved for the chat. The name is whatever it chose: nobody has checked it yet. */
export interface SavedFile {
  name: string;
  bytes: Uint8Array;
}

export interface PythonResult {
  ended: Ended;
  /** What it printed, standard output and errors in order, cut like `read` cuts. */
  output: string;
  /** The last expression's value, as Python writes it. */
  value?: string;
  /** The traceback. */
  error?: string;
  /** PNG, checked. */
  pictures: PythonPicture[];
  files: SavedFile[];
  /** How long the code ran, without waiting and starting. */
  ms: number;
  /** What was cut, left out or stopped, in plain words, for the model and the page. */
  notes: string[];
}

/** It didn't run, and this says why, in words for the model and the page. */
export class PythonFailed extends Error {
  constructor(message: string, readonly reason: "down" | "busy" | "too_large" | "cancelled") {
    super(message);
  }
}

export interface PythonTimes {
  /** From the request until the code runs: a process may have to start first. */
  startMs: number;
  /** For the run. A little more than the runner's own limit, which should come first. */
  runMs: number;
  /** For a turn, when others are running. */
  waitMs: number;
}
const TIMES: PythonTimes = { startMs: 65_000, runMs: 20_000, waitMs: 90_000 };
const LIMIT_S = 15;
/** What is printed is told at most this often while the code runs. */
const TELL_MS = 100;
/** What is left for the code of the 1.25 GB that its process may have (web/python/box.sh). */
const MEMORY = "350 MB";
/** For people who want to know. The version is the container's (web/python/Dockerfile). */
export const HOW = "Python 3.14 in WebAssembly";

export class Python {
  private readonly turns = new Turns();
  private readonly times: PythonTimes;
  /** `url`: the runner's, such as http://python:8493. */
  constructor(private readonly url: string, times: Partial<PythonTimes> = {}) {
    this.times = { ...TIMES, ...times };
  }

  /** Runs `code` for a person. In it, `files` has the bytes of each by its name. Throws PythonFailed when it couldn't run.
   * `onOutput`: all that was printed so far, checked and cut like the result, a few times a second while it runs. */
  async run(person: string, code: string, files: readonly PythonFile[] = [], opts: { signal?: AbortSignal; onStage?: (s: Stage, why?: Ended) => void; onOutput?: (output: string) => void } = {}): Promise<PythonResult> {
    const job = pack(code, files);
    const { signal, onStage } = opts;
    const cancelled = () => new PythonFailed("Cancelled.", "cancelled");
    if (signal?.aborted) throw cancelled();
    const leave = await this.turns.take(person, () => onStage?.("waiting"), this.times.waitMs, signal);
    if (!leave) throw signal?.aborted ? cancelled() : new PythonFailed("Python is busy with other people's code right now. Try again in a moment.", "busy");
    try {
      onStage?.("starting");
      const result = await this.ask(job, () => onStage?.("running"), signal, opts.onOutput);
      onStage?.(result.ended === "done" || result.ended === "error" ? "done" : "stopped", result.ended);
      return result;
    } catch (err) {
      if (signal?.aborted) throw cancelled();
      throw err;
    } finally {
      leave();
    }
  }

  /** Whether the runner answers and has a process ready. */
  async ready(): Promise<boolean> {
    try {
      const res = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(3000), redirect: "error" });
      return res.ok && ((await res.json()) as { ready?: unknown }).ready === true;
    } catch {
      return false;
    }
  }

  private async ask(job: Blob, running: () => void, signal?: AbortSignal, onOutput?: (output: string) => void): Promise<PythonResult> {
    const stop = new AbortController();
    const from = performance.now();
    let late = false, ran = false;
    const after = (ms: number) => setTimeout(() => ((late = true), stop.abort()), ms);
    let timer = after(this.times.startMs);
    const answer = new Answer();
    // The first at once, then what has come since, however fast it comes. Output that is too long stops growing at its cut.
    let told = "", next: ReturnType<typeof setTimeout> | null = null;
    const tell = () => {
      const now = answer.more();
      next = now === null ? null : setTimeout(tell, TELL_MS);
      if (now !== null && now !== told) onOutput!((told = now));
    };
    try {
      const res = await fetch(`${this.url}/run`, { method: "POST", body: job, redirect: "error", signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal });
      if (res.status === 503) throw new PythonFailed("Python is busy right now. Try again in a moment.", "busy");
      if (res.status === 413) throw new PythonFailed("The code and its files are too large together.", "too_large");
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      for await (const line of lines(res.body)) {
        if (answer.take(line) === "running" && !ran) {
          ran = true;
          clearTimeout(timer);
          timer = after(this.times.runMs);
          running();
        }
        if (onOutput && !next) tell();
        if (answer.ended) break;
      }
      if (!ran) throw new Error("no process started");
    } catch (err) {
      if (err instanceof PythonFailed || signal?.aborted) throw err;
      if (late && ran) answer.ended = "time";
      else if (err instanceof TooMuch) answer.ended = "output";
      else if (!ran) {
        console.warn(`python: ${late ? "no process started in time" : (err as Error).message}`);
        throw new PythonFailed("Python isn't available right now. Go on without it, or try again later.", "down");
      }
    } finally {
      clearTimeout(timer);
      if (next) clearTimeout(next);
      stop.abort(); // the runner ends the process when nobody listens any more
    }
    return answer.result(performance.now() - from);
  }
}

function pack(code: string, files: readonly PythonFile[]): Blob {
  if (code.length > MAX_CODE) throw new PythonFailed(`The code is too long: ${code.length} characters, and at most ${MAX_CODE} can run.`, "too_large");
  if (files.length > MAX_FILES) throw new PythonFailed(`Too many files: at most ${MAX_FILES} can be handed in at once.`, "too_large");
  const parts = files.map((f) => ({ name: f.name.toWellFormed(), as: f.as, bytes: typeof f.content === "string" ? new TextEncoder().encode(f.content) : f.content }));
  const size = parts.reduce((n, p) => n + p.bytes.length, 0);
  if (size > MAX_FILE_BYTES) throw new PythonFailed(`The files are too large together: ${Math.ceil(size / MIB)} MB, and at most ${MAX_FILE_BYTES / MIB} MB can be handed in.`, "too_large");
  const head = JSON.stringify({ code: code.toWellFormed(), files: parts.map((p) => ({ name: p.name, size: p.bytes.length, as: p.as })) });
  return new Blob([`${head}\n`, ...parts.map((p) => p.bytes as Uint8Array<ArrayBuffer>)]);
}

class TooMuch extends Error {}

/** The answer's lines. Throws TooMuch when one, or all together, are longer than any that the runner sends. */
async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "", size = 0;
  for await (const part of body) {
    size += part.length;
    rest += decoder.decode(part, { stream: true });
    for (let i = rest.indexOf("\n"); i >= 0; i = rest.indexOf("\n")) {
      yield rest.slice(0, i);
      rest = rest.slice(i + 1);
    }
    if (rest.length > MAX_LINE || size > MAX_ANSWER) throw new TooMuch();
  }
}

/** Puts together what the runner says, line by line. Whatever isn't what it should be is dropped. */
class Answer {
  ended: Ended | null = null;
  private output = "";
  /** How much of it `more` has given. */
  private given = 0;
  private value?: string;
  private error?: string;
  private readonly pictures: PythonPicture[] = [];
  private left = 0;
  private readonly files: SavedFile[] = [];
  /** The file whose pieces are coming. */
  private open: { name: string; size: number; got: number; pieces: Uint8Array[] } | null = null;
  private saved = 0;
  private notSaved = 0;
  private ms?: number;
  /** How much was printed, as the runner counts: it stops sending at some point. */
  private printed = { chars: 0, lines: 0 };

  take(line: string): "running" | null {
    let f: Record<string, unknown>;
    try {
      f = JSON.parse(line);
    } catch {
      return null;
    }
    if (typeof f !== "object" || f === null) return null;
    const s = typeof f.s === "string" ? f.s : "";
    switch (f.k) {
      case "stage":
        return s === "running" ? "running" : null;
      case "out":
      case "err":
        if (this.output.length < 4 * READ_MAX_BYTES) this.output += s;
        break;
      case "value":
        this.value = s;
        break;
      case "error":
        // The code can say this itself as often as it likes: the last counts.
        this.error = s;
        break;
      case "picture": {
        const png = picture(s);
        if (png && this.pictures.length < MAX_PICTURES) this.pictures.push(png);
        else this.left++;
        break;
      }
      case "left":
        this.left += count(f.n);
        break;
      case "file": {
        this.close();
        const size = count(f.n);
        if (!s || s.length > MAX_NAME || this.files.length >= MAX_SAVED || this.saved + size > MAX_SAVED_BYTES) this.notSaved++;
        else {
          this.saved += size;
          this.open = { name: s, size, got: 0, pieces: [] };
        }
        break;
      }
      case "part": {
        const piece = this.open && fromBase64(s);
        if (!this.open) break;
        if (!piece || this.open.got + piece.length > this.open.size) {
          this.open = null;
          this.notSaved++;
        } else {
          this.open.got += piece.length;
          this.open.pieces.push(piece);
        }
        break;
      }
      case "over":
        this.notSaved += count(f.n);
        break;
      case "end":
        this.close();
        this.ended = ENDS.has(f.why as Ended) ? (f.why as Ended) : "broken";
        this.ms = count(f.ms);
        this.printed = { chars: count(f.chars), lines: count(f.lines) };
    }
    return null;
  }

  /** All that was printed so far, like the result has it; null when nothing came since the last time. */
  more(): string | null {
    if (this.given === this.output.length) return null;
    this.given = this.output.length;
    return shownOf(this.output).text;
  }

  /** The file is whole, or it isn't there. */
  private close() {
    if (!this.open) return;
    if (this.open.got === this.open.size) this.files.push({ name: this.open.name, bytes: Buffer.concat(this.open.pieces) });
    else this.notSaved++;
    this.open = null;
  }

  result(waited: number): PythonResult {
    const ended = this.ended ?? "broken";
    const notes: string[] = [];
    if (ended === "time") notes.push(`Stopped after ${LIMIT_S} s, the most a run can take. Pictures and the last value come at the end, so there are none.`);
    if (ended === "memory") notes.push(`Stopped: it needed more than the ${MEMORY} of memory that a run has.`);
    if (ended === "output") notes.push("Stopped: it printed far too much.");
    if (ended === "broken") notes.push("Python broke down during the run. This isn't necessarily the code's fault; try again once.");
    const { text, cut } = shownOf(this.output);
    if (cut || this.printed.chars > this.output.length) {
      const of = this.printed.lines > 0 ? ` of ${this.printed.lines} lines` : "";
      notes.push(`The output was cut: this is its start${of}. Print less, or only what matters.`);
    }
    if (this.left > 0) notes.push(`${this.left} ${this.left === 1 ? "picture was" : "pictures were"} left out: a run gives at most ${MAX_PICTURES}, each up to ${MAX_PICTURE / MIB} MB.`);
    const files = ended === "done" ? this.files : [];
    if (ended === "done" && this.notSaved > 0) notes.push(`${this.notSaved === 1 ? "A file" : `${Math.min(this.notSaved, 1000)} files`} in out/ ${this.notSaved === 1 ? "was" : "were"} left out: a run gives at most ${MAX_SAVED}, ${MAX_SAVED_BYTES / MIB} MB together.`);
    return {
      ended, output: text, pictures: this.pictures, files, notes,
      ...(this.value !== undefined ? { value: short(this.value) } : {}), ...(this.error !== undefined ? { error: short(this.error) } : {}),
      ms: Math.round(Math.min(this.ms ?? waited, waited)),
    };
  }
}

const ENDS = new Set<Ended>(["done", "error", "time", "memory", "output", "broken"]);
const count = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0);
/** Without the characters that mean something to a terminal or a database and nothing to a reader. */
const clean = (s: string) => s.toWellFormed().replace(/\r\n/g, "\n").replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "\ufffd");

/** The first whole lines that fit; of a first line that is longer than that, its start. */
function head(text: string, maxLines: number, maxBytes: number): { text: string; cut: boolean } {
  let end = 0, bytes = 0;
  for (let n = 0; n < maxLines && end < text.length; n++) {
    const nl = text.indexOf("\n", end);
    const next = nl < 0 ? text.length : nl + 1;
    bytes += Buffer.byteLength(text.slice(end, next));
    if (bytes > maxBytes) return { text: (end ? text.slice(0, end) : text.slice(0, maxBytes / 4)).toWellFormed(), cut: true };
    end = next;
  }
  return { text: text.slice(0, end), cut: end < text.length };
}
const shownOf = (output: string) => head(clean(output), READ_MAX_LINES, READ_MAX_BYTES);
function short(s: string): string {
  const { text, cut } = head(clean(s), READ_MAX_LINES, READ_MAX_BYTES / 2);
  return cut ? `${text}\n[cut]` : text;
}

const fromBase64 = (s: string) => (s && s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s) ? new Uint8Array(Buffer.from(s, "base64")) : null);

/** A PNG of a size that a browser can take, or null. */
function picture(base64: string): PythonPicture | null {
  if (!base64 || base64.length > (MAX_PICTURE * 4) / 3 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return null;
  const b = new Uint8Array(Buffer.from(base64, "base64"));
  if (sniffImage(b)?.mime !== "image/png" || b.length < 33) return null;
  // Its size stands in the first block, which is always this one.
  const v = new DataView(b.buffer);
  if (v.getUint32(4) !== 0x0d0a1a0a || v.getUint32(12) !== 0x49484452) return null;
  const [w, h] = [v.getUint32(16), v.getUint32(20)];
  return w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE ? { bytes: b, width: w, height: h } : null;
}
