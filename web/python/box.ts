// One run of somebody's Python: a process that loads Pyodide, gives up all it can do, says "ready", gets one job on
// standard input and tells on standard output what came of it. run.ts starts it through box.sh and ends it.
//
// Pyodide isn't a sandbox: Python in it reaches JavaScript in several ways (the js module, ctypes, whatever is found next).
// So by the time the code comes in, JavaScript here has nothing left either: no permissions, no Deno, no way to make code
// from text. The kernel (box.sh) and the container stand behind that.

// @ts-ignore: comes with the image, not with the source
import { loadPyodide } from "/app/pyodide/pyodide.mjs";

const stdin = Deno.stdin, stdout = Deno.stdout;
const pause = new Int32Array(new SharedArrayBuffer(4));
function write(bytes: Uint8Array): number {
  for (let at = 0; at < bytes.length;) {
    try {
      at += stdout.writeSync(bytes.subarray(at));
    } catch (err) {
      if ((err as Error).name !== "WouldBlock") throw err;
      Atomics.wait(pause, 0, 0, 1);
    }
  }
  return bytes.length;
}
const encoder = new TextEncoder();
const send = (frame: object) => write(encoder.encode(`${JSON.stringify(frame)}\n`));

const python = await loadPyodide({
  indexURL: "/app/pyodide/", jsglobals: Object.freeze(Object.create(null)), env: { HOME: "/home/pyodide", MPLBACKEND: "agg" },
  stdout: () => {}, stderr: () => {},
});
// The libraries (pack.ts).
const site = Deno.readFileSync("/app/site.bin");
let from = 0;
for (const [path, size] of JSON.parse(Deno.readTextFileSync("/app/site.json")) as Array<[string, number]>) {
  python.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
  python.FS.writeFile(path, site.subarray(from, from += size), { canOwn: true });
}
python.setStdout({ write, isatty: false });
python.setStderr({ write: (b: Uint8Array) => b.length, isatty: false });
python.setStdin({ stdin: () => null });
python.FS.mkdir("/box");
python.FS.writeFile("/box/box.py", Deno.readTextFileSync("/app/box.py"));
python.runPython("import sys; sys.path.insert(0, '/box'); import box; sys.path.remove('/box'); box.prepare(); box.close()");

const { FS, runPython } = python;
closeUp();
send({ k: "ready" });

// The job: a line of JSON, then the files' bytes one after the other.
const job = readAll();
const nl = job.indexOf(10);
const { code, files } = JSON.parse(new TextDecoder().decode(job.subarray(0, nl))) as { code: string; files: Array<{ name: string; size: number; as?: string }> };
let at = nl + 1;
FS.writeFile("/box/job.json", JSON.stringify({ code, files }));
FS.writeFile("/box/files", job.subarray(at));
try {
  runPython(`
def _start():
    import json, os, sys
    box = sys.modules.pop("box")
    with open("/box/job.json") as f: job = json.load(f)
    files, real = {}, {}
    with open("/box/files", "rb") as f:
        for x in job["files"]:
            b = f.read(x["size"])
            if x.get("as") != "file": files[x["name"]] = b
            if x.get("as") != "text": real[x["name"]] = b
    for name in os.listdir("/box"): os.remove("/box/" + name)
    os.rmdir("/box")
    globals().pop("_start")
    box.run(job["code"], files, real)
_start()`);
} catch (err) {
  // Python itself broke down: out of memory, or too deep in calls.
  const text = String((err as Error)?.message ?? err);
  const memory = /memory|allocation/i.test(text);
  if (!memory) send({ k: "error", s: /call stack|recursion/i.test(text) ? "RecursionError: too many calls inside each other" : "Python broke down and could not go on." });
  send({ k: "end", why: memory ? "memory" : "error", chars: 0, lines: 0 });
}

function readAll(): Uint8Array {
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const part = new Uint8Array(256 * 1024);
    let n: number | null;
    try {
      n = stdin.readSync(part);
    } catch (err) {
      if ((err as Error).name !== "WouldBlock") throw err;
      Atomics.wait(pause, 0, 0, 2);
      continue;
    }
    if (n === null) break;
    parts.push(part.subarray(0, n));
    size += n;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) (all.set(p, at), at += p.length);
  return all;
}

/** Leaves JavaScript with the language and nothing else. */
function closeUp() {
  for (const name of ["read", "write", "net", "env", "run", "sys", "ffi", "import"] as const) Deno.permissions.revokeSync({ name } as Deno.PermissionDescriptor);
  for (const type of Object.keys(FS.filesystems)) if (type !== "MEMFS") delete FS.filesystems[type];
  const no = function () {
    throw new Error("not here");
  };
  no.prototype = Function.prototype; // Pyodide compares things with it
  // No code from text: eval, and the constructors behind every function.
  for (const f of [function () {}, async function () {}, function* () {}, async function* () {}]) {
    Object.defineProperty(Object.getPrototypeOf(f), "constructor", { value: no, writable: false, configurable: false });
  }
  const keep = new Set([
    "Object", "Array", "String", "Number", "Boolean", "Symbol", "BigInt", "Math", "JSON", "Reflect", "Proxy", "Date", "RegExp", "Promise", "Map", "Set", "WeakMap", "WeakSet", "WeakRef", "FinalizationRegistry",
    "Error", "AggregateError", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError", "ArrayBuffer", "SharedArrayBuffer", "Atomics", "DataView",
    "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
    "undefined", "NaN", "Infinity", "isNaN", "isFinite", "parseInt", "parseFloat", "globalThis", "WebAssembly", "TextDecoder", "TextEncoder", "crypto", "performance",
  ]);
  for (let o: object | null = globalThis; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const key of Reflect.ownKeys(o)) {
      if (keep.has(key as string) || (o !== globalThis && key === "constructor")) continue;
      if (!Reflect.deleteProperty(o, key)) Reflect.defineProperty(o, key, { value: undefined });
    }
  }
  // What Pyodide calls when Python breaks down; without it the reason is lost.
  Object.defineProperty(globalThis, "console", { value: Object.freeze({ __proto__: null, log() {}, info() {}, warn() {}, error() {} }), writable: false, configurable: false });
  // Asked by os.getuid() and os.umask().
  Object.defineProperty(globalThis, "process", { value: Object.freeze({ __proto__: null, getuid: () => 1000, umask: () => 0o22 }), writable: false, configurable: false });
  for (const name of ["eval", "Function"]) Object.defineProperty(globalThis, name, { value: no, writable: false, configurable: false });
}
