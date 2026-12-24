// Gets the Python packages when the image is built: those named here and what they need, from Pyodide's own address, each
// checked against the hash in the release's lock file (which came with the pinned npm package). Leaves the lock file with
// only these. deno run --allow-read --allow-write --allow-net=cdn.jsdelivr.net packages.ts <pyodide's folder> <version>

const WANTED = ["numpy", "pandas", "sympy", "matplotlib", "pillow", "tzdata"];
const [dir, version] = Deno.args;
type Package = { file_name: string; sha256: string; depends: string[] };
const lock = JSON.parse(Deno.readTextFileSync(`${dir}/pyodide-lock.json`)) as { packages: Record<string, Package> };
const kept: Record<string, Package> = {};
const add = (name: string) => {
  const p = lock.packages[name];
  if (!p) throw new Error(`${name} isn't in the lock file`);
  if (kept[name]) return;
  kept[name] = p;
  p.depends.forEach(add);
};
WANTED.forEach(add);
for (const [name, p] of Object.entries(kept)) {
  if (!/^[A-Za-z0-9_.-]+\.whl$/.test(p.file_name)) throw new Error(`${name}: unexpected file name`);
  const res = await fetch(`https://cdn.jsdelivr.net/pyodide/v${version}/full/${p.file_name}`, { redirect: "error" });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hash !== p.sha256) throw new Error(`${name}: the hash differs from the lock file's`);
  Deno.writeFileSync(`${dir}/${p.file_name}`, bytes);
  console.log(`${p.file_name} ${bytes.length} ok`);
}
Deno.writeTextFileSync(`${dir}/pyodide-lock.json`, JSON.stringify({ ...lock, packages: kept }));
