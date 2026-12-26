// Gets the Python packages when the image is built: those named here and what they need, from Pyodide's own address, each
// checked against the hash in the release's lock file (which came with the pinned npm package). Leaves the lock file with
// only these. What Pyodide doesn't have comes from PyPI, each file with its hash here; pack.ts unpacks them.
// deno run --allow-read --allow-write --allow-net=cdn.jsdelivr.net,files.pythonhosted.org packages.ts <pyodide's folder> <version>

const WANTED = ["numpy", "pandas", "sympy", "matplotlib", "pillow", "tzdata", "lxml", "typing-extensions"];
/** For Office files and PDF, all of them plain Python. What was checked about each version, and how: the log of INF-37. */
const FROM_PYPI = [
  ["c0/da/977ded879c29cbd04de313843e76868e6e13408a94ed6b987245dc7c8506/openpyxl-3.1.5-py2.py3-none-any.whl", "5282c12b107bffeef825f4617dc029afaf41d0ea60823bbb665ef3079dc79de2"],
  ["c1/8b/5fe2cc11fee489817272089c4203e679c63b570a5aaeb18d852ae3cbba6a/et_xmlfile-2.0.0-py3-none-any.whl", "7a91720bc756843502c3b7504c77b8fe44217c85c537d85037f0f536151b2caa"],
  ["d0/00/1e03a4989fa5795da308cd774f05b704ace555a70f9bf9d3be057b680bcf/python_docx-1.2.0-py3-none-any.whl", "3fd478f3250fbbbfd3b94fe1e985955737c145627498896a8a6bf81f4baf66c7"],
  ["d9/4f/00be2196329ebbff56ce564aa94efb0fbc828d00de250b1980de1a34ab49/python_pptx-1.0.2-py3-none-any.whl", "160838e0b8565a8b1f67947675886e9fea18aa5e795db7ae531606d68e785cba"],
  ["a8/30/c896baec721610b0c594ff3660387c21227c8fa0ed05610cae036c90447e/xlsxwriter-3.3.5-py3-none-any.whl", "655bd84020f3edbff5b5b6bd188d0b9865064c999aafccdae63e44d3f9dadf7e"],
  ["0c/27/855f823c6d03844599493065fe6128070150f623bd009eb1cb6c5aa9f7b3/pypdf-7.3.1-py3-none-any.whl", "2068a8b29c28e498eb1c1fe531c53ef8f9be323252cb42fb9b3d1d3190ea91c3"],
  ["2f/b0/f0e770163d0e635c81e8ba117686e31c6b172715e1185ff00ea2eb0b2f3d/fpdf2-2.9.0-py3-none-any.whl", "e57f9eb183a61bbfc1a16ccb3eb68654f9ef3de0d9a78e37015a0df2eb29ab89"],
] as const;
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
async function get(url: string, sha256: string, to: string) {
  const name = url.split("/").pop()!;
  if (!/^[A-Za-z0-9_.-]+\.whl$/.test(name)) throw new Error(`${name}: unexpected file name`);
  const res = await fetch(url, { redirect: "error" });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hash !== sha256) throw new Error(`${name}: the hash isn't the one it should have`);
  Deno.writeFileSync(`${to}/${name}`, bytes);
  console.log(`${name} ${bytes.length} ok`);
}
WANTED.forEach(add);
for (const p of Object.values(kept)) await get(`https://cdn.jsdelivr.net/pyodide/v${version}/full/${p.file_name}`, p.sha256, dir!);
Deno.mkdirSync(`${dir}/pypi`);
for (const [path, sha256] of FROM_PYPI) await get(`https://files.pythonhosted.org/packages/${path}`, sha256, `${dir}/pypi`);
Deno.writeTextFileSync(`${dir}/pyodide-lock.json`, JSON.stringify({ ...lock, packages: kept }));
