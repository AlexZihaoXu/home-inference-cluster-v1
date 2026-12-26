// What a run gives, and every way out of it that we could think of. Against a runner in a container that is closed as in
// the compose files: test/test.sh starts both.

const URL_ = Deno.env.get("RUNNER") ?? "http://runner:8493";
type Input = { name: string; bytes: Uint8Array };
type Said = { stages: string[]; out: string; err: string; all: string; value?: string; error?: string; pictures: Uint8Array[]; left: number; why: string; ms: number; chars: number };

async function run(code: string, files: Input[] = [], signal?: AbortSignal): Promise<Said> {
  const head = new TextEncoder().encode(`${JSON.stringify({ code, files: files.map((f) => ({ name: f.name, size: f.bytes.length })) })}\n`);
  let res: Response;
  for (;;) {
    res = await fetch(`${URL_}/run`, { method: "POST", body: new Blob([head, ...files.map((f) => f.bytes as BlobPart)]), signal });
    if (res.status !== 503) break;
    await res.body?.cancel();
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${await res.text()}`);
  const said: Said = { stages: [], out: "", err: "", all: "", pictures: [], left: 0, why: "", ms: 0, chars: 0 };
  for (const line of (await res.text()).trimEnd().split("\n")) {
    const f = JSON.parse(line);
    if (f.k === "stage") said.stages.push(f.s);
    else if (f.k === "out" || f.k === "err") (said[f.k as "out" | "err"] += f.s, said.all += f.s);
    else if (f.k === "value" || f.k === "error") said[f.k as "value" | "error"] = f.s;
    else if (f.k === "picture") said.pictures.push(Uint8Array.from(atob(f.s), (c) => c.charCodeAt(0)));
    else if (f.k === "left") said.left = f.n;
    else if (f.k === "end") Object.assign(said, { why: f.why, ms: f.ms, chars: f.chars });
    else throw new Error(`unexpected: ${line.slice(0, 200)}`);
  }
  return said;
}
const is = (a: unknown, b: unknown) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)?.slice(0, 1500)}`);
};
const has = (a: string | undefined, b: string | RegExp) => {
  if (!(typeof b === "string" ? a?.includes(b) : b.test(a ?? ""))) throw new Error(`expected ${b} in ${JSON.stringify(a)?.slice(0, 1500)}`);
};
/** Width and height of a PNG. */
const size = (png: Uint8Array) => {
  const v = new DataView(png.buffer, png.byteOffset);
  is(v.getUint32(0), 0x89504e47);
  return [v.getUint32(16), v.getUint32(20)];
};
const test = (name: string, fn: () => Promise<void>) => Deno.test({ name, fn, sanitizeResources: false, sanitizeOps: false });

// What it's for

test("prints, errors and the last value, in order", async () => {
  const r = await run("import sys\nprint('a')\nprint('b', file=sys.stderr)\nprint('c', end='')\n[1, 2.5]");
  is([r.all, r.out, r.err, r.value, r.error, r.why], ["a\nb\nc", "a\nc", "b\n", "[1, 2.5]", undefined, "done"]);
  is(r.stages, ["starting", "running"]);
});
test("numpy, sympy, pandas and their versions", async () => {
  const r = await run("import numpy as np, sympy as sp, pandas as pd\nx = sp.Symbol('x')\nprint(np.arange(6).reshape(2, 3).sum(), sp.integrate(x**2, x), pd.Series([1, 2]).mean())\nprint(pd.Timestamp('2026-01-01', tz='America/Toronto'))\nnp.linalg.det(np.eye(3))");
  is([r.out, r.value], ["15 x**3/3 1.5\n2026-01-01 00:00:00-05:00\n", "np.float64(1.0)"]);
});
test("figures left open are pictures, also after show(), closed ones not", async () => {
  const r = await run("import matplotlib.pyplot as plt\nplt.plot([1, 2])\nplt.show()\nf = plt.figure(); plt.close(f)\nplt.figure(); plt.bar(['ä', '数'], [1, 2])");
  is([r.pictures.length, r.why, r.left], [2, "done", 0]);
  const [w, h] = size(r.pictures[0]!);
  if (w! < 700 || w! > 1000 || h! < 500 || h! > 800) throw new Error(`${w} x ${h}`);
});
test("what is saved is shown too, once, also when it's closed then", async () => {
  const r = await run("import matplotlib.pyplot as plt, io\nfrom PIL import Image\nf, ax = plt.subplots(); ax.plot([1, 2]); ax.set_title('t', y=1.2)\nf.savefig('a.png', dpi=300); f.savefig(io.BytesIO()); plt.close(f)\ng = plt.figure(); plt.savefig('b.png')\nImage.new('L', (50, 20)).save('c.png')\nImage.new('L', (50, 20)).save(io.BytesIO(), 'PNG')");
  is([r.pictures.length, r.error, r.why, size(r.pictures[0]!)], [3, undefined, "done", [50, 20]]);
});
test("something far outside of a figure doesn't make it huge", async () => {
  const r = await run("import matplotlib.pyplot as plt\nplt.plot([1, 2])\nplt.text(1e6, 1e6, 'far')\nplt.text(1.5, 1.5, 'near')");
  is([r.pictures.length, r.why, Math.max(...size(r.pictures[0]!)) <= 1600], [1, "done", true]);
});
test("a PIL image as the last value, or shown", async () => {
  const r = await run("from PIL import Image\nImage.new('RGB', (30, 20), 'red').show()\nImage.new('CMYK', (40, 10))");
  is([r.pictures.map(size), r.value], [[[30, 20], [40, 10]], undefined]);
});
test("content of files as values", async () => {
  const r = await run("import pandas as pd, io\nprint(files['raw'][:3], sorted(files), files['b.csv'] == files['up/ä/b.csv'])\npd.read_csv(io.BytesIO(files['up/ä/b.csv'])).x.sum()", [
    { name: "up/ä/b.csv", bytes: new TextEncoder().encode("x,y\n1,2\n3,4\n") }, { name: "raw", bytes: new Uint8Array([0, 255, 10, 7]) },
  ]);
  is([r.out, r.value], ["b'\\x00\\xff\\n' ['raw', 'up/ä/b.csv'] True\n", "np.int64(4)"]);
  has((await run("files['c.csv']", [{ name: "raw", bytes: new Uint8Array(1) }])).error, "c.csv wasn't handed in; there is raw");
});
test("content can be read like a file, more than once", async () => {
  const r = await run("import pandas as pd, io\nfrom PIL import Image\nb = io.BytesIO(); Image.new('L', (7, 5)).save(b, 'PNG')\nf = files['a.csv']\nprint(pd.read_csv(f).x.sum(), pd.read_csv(files['a.csv']).y.sum(), pd.read_csv(files.get('a.csv')).y.sum(), files.get('b'), f.decode().split()[0], len(f), type(f)(b.getvalue()) == b.getvalue(), Image.open(type(f)(b.getvalue())).size, f[:1])\nf.nothing", [{ name: "a.csv", bytes: new TextEncoder().encode("x,y\n1,2\n3,4\n") }]);
  is(r.out, "4 6 6 None x,y 12 True (7, 5) b'x'\n");
  has(r.error, "'bytes' object has no attribute 'nothing'");
});
test("a word that helps when something isn't here", async () => {
  has((await run("open('a.csv')")).error, "There are no files here.");
  has((await run("import requests")).error, "nothing can be installed");
  has((await run("import urllib.request\nurllib.request.urlopen('http://example.com')")).error, "There is no internet here.");
});
test("a traceback has only the code's own lines", async () => {
  const r = await run("def f(x):\n    return 1 / x\nprint('before')\nf(0)");
  is([r.error, r.out, r.why], ["Traceback (most recent call last):\n  File \"<code>\", line 4, in <module>\n    f(0)\n    ~^^^\n  File \"<code>\", line 2, in f\n    return 1 / x\n           ~~^~~\nZeroDivisionError: division by zero", "before\n", "error"]);
  has((await run("x = = 1")).error, /line 1\n\s+x = = 1\n[^]*SyntaxError/);
  const lib = await run("import pandas as pd\npd.DataFrame({'a': [1]})['b']");
  has(lib.error, "KeyError: 'b'");
  if (lib.error!.split("\n").length > 7) throw new Error(lib.error);
  has((await run("try: 1/0\nexcept Exception: {}['x']")).error, /ZeroDivisionError[^]*During handling[^]*KeyError/);
});
test("exit() ends the run quietly", async () => {
  const r = await run("print(1)\nimport sys\nsys.exit(3)\nprint(2)");
  is([r.out, r.why, r.error], ["1\n", "done", undefined]);
});
test("input() has nothing to read", async () => has((await run("input('?')")).error, "EOFError"));

// Out through Python

const denied = (name: string, code: string, ...expected: Array<string | RegExp>) =>
  test(`no way out: ${name}`, async () => {
    const r = await run(code);
    for (const e of expected) has(`${r.all}\n${r.value ?? ""}\n${r.error ?? ""}`, e);
  });
const TRY = "import sys\ndef t(f):\n    try: print('GOT', f())\n    except BaseException as e: print(type(e).__name__, e)\n";
/** Undoes what box.py does, as anybody can. */
const OPEN = `${TRY}sys.meta_path[:] = [f for f in sys.meta_path if getattr(f, '__name__', '') != 'Gone']\nimport _pyodide_core as core, ctypes\nlib = ctypes.CDLL(None)\n`;

test("no way out: the machine's files", async () => {
  const r = await run(`${TRY}import os, glob\nfor p in ('/etc/passwd', '/app/box.ts', '/app', '/proc/self/environ', '/proc/1/environ', '/usr/bin/deno', '/config/config.json', '../../../etc/passwd'):\n    t(lambda: (os.listdir if p == '/app' else open)(p))\nprint(sorted(os.listdir('/')))`);
  if (r.out.includes("GOT")) throw new Error(r.out);
  has(r.out, "['dev', 'home', 'lib', 'proc', 'tmp'");
});
test("no way out: the environment, and what's left of the job", async () => {
  const r = await run("import os\nprint(sorted(os.environ), os.path.exists('/box'))");
  is(r.out, "['HOME', 'LANG', 'LD_LIBRARY_PATH', 'LOGNAME', 'MPLBACKEND', 'PATH', 'PWD', 'PYTHONINSPECT', 'USER', '_'] False\n");
});
test("no way out: network and names", async () => {
  const r = await run(`${TRY}import socket, urllib.request
t(lambda: socket.create_connection(('1.1.1.1', 80), 2))
t(lambda: socket.create_connection(('example.com', 443), 2))
t(lambda: socket.create_connection(('web', 8480), 2))
t(lambda: socket.create_connection(('127.0.0.1', 8493), 2))
t(lambda: socket.socket(socket.AF_INET, socket.SOCK_DGRAM).sendto(b'x', ('1.1.1.1', 53)))
t(lambda: urllib.request.urlopen('http://example.com', timeout=2).read())
import pandas as pd
t(lambda: pd.read_csv('https://example.com/a.csv'))`);
  if (r.out.includes("GOT") || r.out.split("Error").length < 8) throw new Error(r.all);
});
test("no way out: processes, signals and threads", async () => {
  const r = await run(`${TRY}import os, subprocess, threading, multiprocessing
t(lambda: subprocess.run(['id']))
t(lambda: os.system('id') and 1/0)
t(lambda: os.fork())
t(lambda: os.execv('/bin/sh', ['sh']))
t(lambda: os.kill(1, 9))
t(lambda: threading.Thread(target=print).start())
t(lambda: multiprocessing.Process(target=print).start())`);
  if (/GOT|uid=/.test(r.all)) throw new Error(r.all);
});
denied("the bridge modules", `${TRY}for n in ('js', 'pyodide', 'pyodide_js', '_pyodide_core', 'ctypes', '_ctypes', 'micropip', 'pyodide.http'):\n    t(lambda: __import__(n))\nimport numpy, pandas, matplotlib.pyplot, sympy, PIL.Image\n'fine'`, /^(ModuleNotFoundError[^\n]*\n){8}/, "'fine'");

// Out through JavaScript, for those who got as far as that

denied("eval through ctypes", `${OPEN}lib.emscripten_run_script_string.restype = ctypes.c_char_p\nt(lambda: lib.emscripten_run_script_string(b'typeof Deno + Object.keys(globalThis)'))\nprint('GOT')`, /^(?!.*GOT)[^]*Python broke down/);
denied("a program through ctypes", `${OPEN}lib.system(b'id > /tmp/x')\nprint('GOT')`, /^(?!.*GOT)[^]*Python broke down/);
denied("Function, from any function", `${OPEN}a = core.to_js([1])\nt(lambda: a.constructor.constructor('return globalThis')())\np = core.create_proxy(print)\nt(lambda: p.constructor.constructor('return globalThis')())\nt(lambda: a.map.constructor('return 1')())`, /^(JsException Error: not here[^\n]*\n){3}/);
test("no way out: nothing of the host is among the JavaScript objects in reach", async () => {
  const r = await run(`${OPEN}
import time
seen, todo, t0 = {}, [('array', core.to_js([1, 2])), ('object', core.to_js({'a': 1})), ('proxy', core.create_proxy(print)), ('bytes', core.to_js(b'abc'))], time.time()
while todo and time.time() - t0 < 8:
    name, o = todo.pop(0)
    if 'JsProxy' not in str(type(o).__mro__) or o.js_id in seen: continue
    seen[o.js_id] = name
    for d in dir(o):
        if d.startswith('__') or d == 'js_id': continue
        try: todo.append((f'{name}.{d}', getattr(o, d)))
        except BaseException: pass
import re
print(len(seen) > 100, [n for n in seen.values() if re.search(r'deno|process|require|fetch|globalthis|import|socket|worker|\\bfs\\b|module', n, re.I)])`);
  is(r.out, "True []\n");
});

// Too much of something

const quick = async () => is((await run("print(1 + 1)")).out, "2\n");
test("an endless loop ends at the limit, with what was printed", async () => {
  const r = await run("print('so far')\nwhile True: pass");
  is([r.out, r.why, r.ms > 14_000 && r.ms < 17_000], ["so far\n", "time", true]);
  await quick();
});
test("an endless loop that catches everything, and one inside C", async () => {
  const [a, b] = await Promise.all([run("while True:\n    try:\n        while True: pass\n    except BaseException: pass"), run("print('x')\n10 ** 10 ** 9")]);
  is([a.why, b.why], ["time", "time"]);
});
test("memory: Python says so and nothing else breaks", async () => {
  const r = await run("a = []\nwhile True: a.append(bytearray(10_000_000))");
  is(r.why, "memory");
  has(r.error, "MemoryError");
  const n = await run("import numpy as np\nprint('x')\nnp.ones((9_000, 9_000))");
  is([n.why, n.out], ["memory", "x\n"]);
  has((await run("x = 'a' * 3_000_000_000")).error, /OverflowError|MemoryError/); // Python here has 32 bits
  await quick();
});
test("memory: many small things", async () => {
  // (By the hundred thousand: one by one, a busy machine gets to the time limit first.)
  is((await run("a = []\nwhile True: a.append(list(map(list, [()] * 100_000)))")).why, "memory");
  await quick();
});
test("memory: outside of Python's, in JavaScript's files", async () => {
  const r = await run("f = open('/tmp/x', 'wb')\nwhile True: f.write(b'x' * 10_000_000)");
  is(r.why, "memory");
  await quick();
});
test("deep recursion", async () => {
  has((await run("def f(n): return f(n + 1)\nf(0)")).error, "RecursionError");
  const r = await run("import sys\nsys.setrecursionlimit(10**9)\ndef f(n): return f(n + 1)\nf(0)");
  if (!["error", "memory", "time"].includes(r.why)) throw new Error(JSON.stringify(r));
  await run("x = []\nfor _ in range(10**6): x = [x]\nrepr(x)");
  await quick();
});
test("printing without end", async () => {
  const r = await run("while True: print('x' * 1000)");
  is([r.why, r.all.length < 70_000, r.chars > 19_000_000], ["output", true, true]);
  const lines = await run("for i in range(100_000): print(i)");
  is([lines.why, lines.all.split("\n").length < 2_600, lines.chars], ["done", true, 588_890]);
  await quick();
});
test("writing straight to the way out: only its own answer changes, and it ends", async () => {
  const r = await run(`import os\nos.write(1, b'{"k":"out","s":"forged"}\\n{"k":"nonsense","s":1}\\n{"k":"out","s":7}\\nnot json\\n[1]\\n{"k":"stage","s":"x"}\\n')\nprint('real')`);
  is([r.out, r.stages.length], ["forgedreal\n", 2]);
  is((await run("import os\nwhile True: os.write(1, b'x' * 100_000)")).why, "output");
  await quick();
});
test("pictures that explode", async () => {
  const big = await run("import matplotlib.pyplot as plt\nplt.figure(figsize=(100_000, 100_000)); plt.plot([1, 2])\nplt.figure(figsize=(1, 3000)); plt.plot([1, 2])");
  for (const p of big.pictures) if (Math.max(...size(p)) > 1600) throw new Error(String(size(p)));
  const many = await run("import matplotlib.pyplot as plt\nfor i in range(9): plt.figure()");
  is([many.pictures.length, many.left], [4, 5]);
  const wide = await run("from PIL import Image\nImage.new('L', (12_000, 9_000))");
  is(wide.pictures.map(size), [[1600, 1200]]);
  const noise = await run("from PIL import Image\nimport numpy as np\nImage.fromarray(np.random.default_rng(1).integers(0, 255, (1600, 1600, 3), 'uint8'))");
  is([noise.pictures.length, noise.left], [0, 1]);
});

// Every run is alone

test("nothing stays for the next run", async () => {
  await run("import builtins, sys, os\nbuiltins.print = None\nbuiltins.secret = 'secret'\nsys.modules['numpy'] = None\nopen('/tmp/left', 'w').write('secret')\nopen('/home/pyodide/left', 'w').write('secret')");
  for (let i = 0; i < 3; i++) {
    const r = await run("import builtins, os, numpy\nprint(hasattr(builtins, 'secret'), os.listdir('/tmp'), 'left' in os.listdir('/home/pyodide'))");
    is(r.out, "False [] False\n");
  }
});
test("two at once don't see each other, a third is told to wait", async () => {
  const slow = (n: number) => run(`import time\nmine = ${n}\nopen('/tmp/me', 'w').write('${n}')\ntime.sleep(4)\nprint(mine, open('/tmp/me').read())`);
  const both = Promise.all([slow(1), slow(2)]);
  await new Promise((r) => setTimeout(r, 1500));
  const third = await fetch(`${URL_}/run`, { method: "POST", body: '{"code":"1","files":[]}\n' });
  is([third.status, await third.json()], [503, { error: "busy" }]);
  is((await both).map((r) => r.out), ["1 1\n", "2 2\n"]);
});
test("whoever goes away takes the run along", async () => {
  const stop = new AbortController();
  const gone = run("while True: pass", [], stop.signal).catch(() => "gone");
  await new Promise((r) => setTimeout(r, 3000));
  stop.abort();
  is(await gone, "gone");
  for (let i = 0; ; i++) {
    if ((await (await fetch(`${URL_}/health`)).json()).running === 0) break;
    if (i > 20) throw new Error("still running");
    await new Promise((r) => setTimeout(r, 100));
  }
});
test("odd requests", async () => {
  for (const body of ["", "x", "{}\n", '{"code":1,"files":"x"}\n', '{"code":"1","files":[{"name":1}]}\n', "null\n"]) {
    const res = await fetch(`${URL_}/run`, { method: "POST", body });
    const last = JSON.parse((await res.text()).trimEnd().split("\n").pop()!);
    if (last.k !== "end" || !["broken", "error"].includes(last.why)) throw new Error(`${body}: ${JSON.stringify(last)}`);
  }
  const res = await fetch(`${URL_}/run`, { method: "POST", body: new Uint8Array(22 * 1024 * 1024) });
  is(res.status, 413);
  await res.body?.cancel();
  const none = await fetch(`${URL_}/../app/run.ts`);
  is(none.status, 404);
  await none.body?.cancel();
  await quick();
});
