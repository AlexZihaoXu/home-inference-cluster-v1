// Runs Python for the chat (docs/python.md). The web server sends one job per request, POST /run: a line of JSON
// ({ code, files: [{ name, size, as }] }; `as`: box.py), then the files' bytes. The answer is lines of JSON, as things happen:
//   { k: "stage", s: "starting" | "running" }       from here, not from the code
//   { k: "out" | "err" | "value" | "error", s }     text
//   { k: "picture", s }                             a PNG, base64
//   { k: "left", n }                                pictures too many or too large
//   { k: "file", s, n }                             a file that the code saved in out/: its path in there, and its size
//   { k: "part", s }                                the next piece of that file, base64
//   { k: "over", n }                                files too many or too large
//   { k: "end", why, ms, chars, lines }             done, error, time, memory, output or broken; always the last
// Every job gets a process of its own (box.ts, started through box.sh), which is killed afterwards. One is kept ready,
// so that a job doesn't wait for Python to load. Whatever a process says is only passed on when it looks like the above.

const PORT = 8493;
const AT_ONCE = 2;
const LIMIT_MS = 15_000;
const START_MS = 60_000;
const MAX_JOB = 33 * 1024 * 1024;
const MAX_LINE = 6 * 1024 * 1024;
/** 30 MiB of files and four pictures of 4 MiB, as base64, and the text. */
const MAX_SAID = 64 * 1024 * 1024;
const MAX_NAME = 1000;
const MEMORY_PAGES = 512 * 16; // of 64 KiB

const DENO = [
  "run", "--no-config", "--import-map=/app/imports.json", "--no-remote", "--no-npm", "--no-code-cache", "--no-prompt", "--allow-read=/app",
  `--v8-flags=--wasm-max-mem-pages=${MEMORY_PAGES},--max-old-space-size=256`, "/app/box.ts",
];

type Frame = Record<string, string | number>;
const TEXT = new Set(["out", "err", "value", "error", "picture", "part"]);
const WHY = new Set(["done", "error", "memory", "output"]);
/** How a process ends without memory: the kernel kills it, or JavaScript gives up. */
const NO_MEMORY = new Set(["SIGKILL", "SIGTRAP", "SIGABRT", "SIGILL"]);
const count = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : 0);

/** The line as one of the frames above, or null. */
function frame(line: string): Frame | null {
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const k = v.k;
  if (typeof k !== "string") return null;
  if (TEXT.has(k)) return typeof v.s === "string" ? { k, s: v.s } : null;
  if (k === "left" || k === "over") return { k, n: count(v.n) };
  if (k === "file") return typeof v.s === "string" && v.s.length <= MAX_NAME ? { k, s: v.s, n: count(v.n) } : null;
  if (k === "end") return typeof v.why === "string" && WHY.has(v.why) ? { k, why: v.why, chars: count(v.chars), lines: count(v.lines) } : null;
  return k === "ready" ? { k } : null;
}

class Box {
  private readonly child = new Deno.Command("/app/box.sh", {
    // Deno wants the name of a cache folder; there is none, and none can be made.
    args: DENO, clearEnv: true, env: { DENO_DIR: "/nowhere" }, stdin: "piped", stdout: "piped", stderr: "null",
  }).spawn();
  private readonly frames = this.read();
  private said = 0;
  readonly status = this.child.status;
  /** Resolves when Python has loaded; false when that failed. */
  readonly ready: Promise<boolean>;

  constructor() {
    const timer = setTimeout(() => this.kill(), START_MS);
    this.ready = this.frames.next().then((f) => (clearTimeout(timer), !f.done && f.value.k === "ready"), () => false);
  }

  kill() {
    try {
      this.child.kill("SIGKILL");
    } catch { /* it has ended */ }
  }

  private async *read(): AsyncGenerator<Frame> {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const part of this.child.stdout) {
      this.said += part.length;
      if (this.said > MAX_SAID) throw new Error("output");
      rest += decoder.decode(part, { stream: true });
      for (let i = rest.indexOf("\n"); i >= 0; i = rest.indexOf("\n")) {
        const f = frame(rest.slice(0, i));
        rest = rest.slice(i + 1);
        if (f) yield f;
      }
      if (rest.length > MAX_LINE) throw new Error("output");
    }
  }

  /** Gives it the job; tells `say` everything up to the end. */
  async run(job: Uint8Array, say: (f: Frame) => void) {
    const from = performance.now();
    let why: string | undefined, over = false;
    const timer = setTimeout(() => ((over = true), this.kill()), LIMIT_MS);
    let end: Frame = { k: "end" };
    try {
      // Not awaited alone: a process that ends early never reads all of it.
      const w = this.child.stdin.getWriter();
      w.write(job).then(() => w.close()).catch(() => {});
      for await (const f of this.frames) {
        if (f.k === "end") {
          end = f;
          why = f.why as string;
          break;
        }
        if (f.k !== "ready") say(f);
      }
    } catch (err) {
      why = (err as Error).message === "output" ? "output" : "broken";
    } finally {
      clearTimeout(timer);
      this.kill();
    }
    const status = await this.status;
    if (!why) why = over || status.signal === "SIGXCPU" ? "time" : NO_MEMORY.has(status.signal ?? "") ? "memory" : "broken";
    say({ ...end, why, ms: Math.round(performance.now() - from) });
  }
}

let warm: Box | null = null;
let failed = 0;
function heat() {
  if (warm) return;
  const box = warm = new Box();
  box.ready.then(async (ok) => {
    if (ok) {
      failed = 0;
      await box.status; // it may also end while it waits
      if (warm === box) (warm = null), heat();
      return;
    }
    box.kill();
    if (warm !== box) return; // somebody took it, and says so
    warm = null;
    console.error("python: a process could not start");
    setTimeout(heat, Math.min(60_000, 1000 * 2 ** failed++));
  });
}

let running = 0;
const no = (status: number, error: string) => Response.json({ error }, { status });

async function run(req: Request): Promise<Response> {
  if (running >= AT_ONCE) return no(503, "busy");
  running++;
  let box: Box | null = null, gone = false;
  const left = () => {
    gone = true;
    box?.kill();
  };
  let job: Uint8Array;
  try {
    job = await body(req);
  } catch {
    running--;
    return no(413, "too large");
  }
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    async start(to) {
      const say = (f: Frame) => {
        if (!gone) to.enqueue(encoder.encode(`${JSON.stringify(f)}\n`));
      };
      try {
        say({ k: "stage", s: "starting" });
        heat();
        // Nobody else gets this one: the next is started right away.
        box = warm!;
        warm = null;
        if (!(await box.ready)) throw new Error("not ready");
        heat();
        if (gone) return;
        say({ k: "stage", s: "running" });
        await box.run(job, say);
      } catch {
        say({ k: "end", why: "broken", ms: 0, chars: 0, lines: 0 });
      } finally {
        box?.kill();
        running--;
        if (!gone) to.close();
        heat();
      }
    },
    cancel: left,
  }), { headers: { "content-type": "application/x-ndjson" } });
}

async function body(req: Request): Promise<Uint8Array> {
  if (Number(req.headers.get("content-length") ?? 0) > MAX_JOB) throw new Error("too large");
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of req.body ?? []) {
    size += part.length;
    if (size > MAX_JOB) throw new Error("too large");
    parts.push(part);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) (all.set(p, at), at += p.length);
  return all;
}

heat();
Deno.serve({ hostname: "0.0.0.0", port: PORT, onListen: () => console.log(`python: listening on ${PORT}`) }, async (req) => {
  const { pathname } = new URL(req.url);
  if (req.method === "POST" && pathname === "/run") return await run(req);
  if (req.method === "GET" && pathname === "/health") return Response.json({ ready: warm !== null && (await warm.ready), running });
  return no(404, "not found");
});
