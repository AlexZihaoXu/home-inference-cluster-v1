// Packs the libraries for box.ts when the image is built: installs them in Pyodide, compiles them (which each run would do
// again, for ten seconds), and writes all files one after the other, with a list of where each begins. The sources stay out.
// The same for Python's own library, which stays one zip file.
// deno run --allow-read --allow-write pack.ts

// @ts-ignore: comes with the image, not with the source
import { loadPyodide } from "/build/pyodide/pyodide.mjs";

const lock = JSON.parse(Deno.readTextFileSync("/build/pyodide/pyodide-lock.json"));
const python = await loadPyodide({ indexURL: "/build/pyodide/", env: { HOME: "/home/pyodide", MPLBACKEND: "agg" } });
await python.loadPackage(Object.keys(lock.packages), { checkIntegrity: true });
python.FS.mkdir("/pypi");
for (const f of Deno.readDirSync("/build/pyodide/pypi")) python.FS.writeFile(`/pypi/${f.name}`, Deno.readFileSync(`/build/pyodide/pypi/${f.name}`));
python.runPython(`
import compileall, importlib, os, sys, zipfile
site = next(p for p in sys.path if p.endswith("site-packages"))
# What came from PyPI: plain Python, so unpacking is all that installing does. (".data" holds programs for a command line.)
for name in sorted(os.listdir("/pypi")):
    with zipfile.ZipFile("/pypi/" + name) as z:
        z.extractall(site, [n for n in z.namelist() if ".data/" not in n])
importlib.invalidate_caches()
import io, matplotlib.pyplot as plt
plt.figure().savefig(io.BytesIO(), format="png")  # makes the list of fonts
assert compileall.compile_dir(site, quiet=1, legacy=True)
paths = []
for top in (site, "/home/pyodide/.cache"):
    for folder, _, names in os.walk(top):
        if "__pycache__" in folder: continue
        for n in sorted(names):
            if not n.endswith((".py", ".pyi", ".h", ".c", ".pyx", ".pxd")): paths.append(os.path.join(folder, n))
assert any("fontlist" in p for p in paths)
open("/list", "w").write("\\n".join(paths))

from importlib._bootstrap_external import _code_to_timestamp_pyc
std = next(p for p in sys.path if p.endswith(".zip"))
with zipfile.ZipFile(std) as old, zipfile.ZipFile("/stdlib.zip", "w") as new:
    for i in old.infolist():
        if i.filename.endswith(".py"):
            code = compile(old.read(i), f"{std}/{i.filename}", "exec", dont_inherit=True)
            new.writestr(i.filename + "c", _code_to_timestamp_pyc(code))
        elif not i.is_dir():
            new.writestr(i.filename, old.read(i))
`);
const index: Array<[string, number]> = [];
const out = Deno.openSync("/build/site.bin", { write: true, create: true, truncate: true });
for (const path of python.FS.readFile("/list", { encoding: "utf8" }).split("\n")) {
  const bytes: Uint8Array = python.FS.readFile(path);
  index.push([path, bytes.length]);
  for (let at = 0; at < bytes.length;) at += out.writeSync(bytes.subarray(at));
}
out.close();
Deno.writeFileSync("/build/pyodide/python_stdlib.zip", python.FS.readFile("/stdlib.zip"));
Deno.writeTextFileSync("/build/site.json", JSON.stringify(index));
console.log(`${index.length} files, ${(index.reduce((n, [, size]) => n + size, 0) / 1024 / 1024).toFixed(1)} MiB`);
