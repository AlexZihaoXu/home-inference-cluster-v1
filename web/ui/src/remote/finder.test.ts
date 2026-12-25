import { expect, test } from "bun:test";
import type { Listed } from "./browse";
import { above, beside, changedBy, closeTab, deletedOf, fitting, left, marked, moveOf, onlyFolder, openFile, pathIn, pieces, rowsOf, shorten, START, TABS, tabNames, toggleFolder, typedTo, unfold } from "./finder";
import type { Folders } from "./tree";
import type { Item } from "./types";

const folder = (names: string, more = false) => ({ list: names.split(" ").filter(Boolean).map((n): Listed => (n.endsWith("/") ? { name: n.slice(0, -1), dir: true } : { name: n, size: 10 })), more });
const FOLDERS: Folders = new Map([["", folder("src/ node_modules/ README.md")], ["src", folder("pages/ lib/ main.ts", true)], ["src/pages", folder("Checkout.tsx index.ts")], ["src/lib", folder("")]]);
const paths = (open: string[]) => rowsOf(FOLDERS, new Set(open)).map((r) => (r.kind === "note" ? `(${r.text})` : r.path));
const step = (tool: "edit" | "write" | "read", what: string, o: object = {}): Item => ({ kind: "tool", id: `${tool} ${what}`, at: 0, tool, what, state: "ok", ...o });

test("the rows of the tree: only what is in open folders, with a word where there is nothing", () => {
  expect(paths([])).toEqual(["src", "node_modules", "README.md"]);
  expect(paths(["src", "src/lib"])).toEqual(["src", "src/pages", "src/lib", "(Empty)", "src/main.ts", "(Only the first 3 are shown)", "node_modules", "README.md"]);
  // Open below a closed one: kept for later.
  expect(paths(["src/pages"])).toEqual(["src", "node_modules", "README.md"]);
  const rows = rowsOf(FOLDERS, new Set(["src", "node_modules"]));
  expect(rows[1]).toMatchObject({ kind: "folder", name: "pages", depth: 1, open: false, at: 1, of: 3 });
  expect(rows.find((r) => r.path === "node_modules")).toMatchObject({ open: true, waits: true });
  expect(rowsOf(new Map(), new Set())).toEqual([]);
});

test("keys: up and down, into a folder and out of it, and letters", () => {
  const rows = rowsOf(FOLDERS, new Set(["src", "src/lib"]));
  expect(moveOf(rows, "src", "ArrowDown")).toEqual({ to: "src/pages" });
  expect(moveOf(rows, "src/lib", "ArrowDown")).toEqual({ to: "src/main.ts" });
  expect(moveOf(rows, "src", "ArrowUp")).toBeNull();
  expect(moveOf(rows, "src/pages", "ArrowRight")).toEqual({ toggle: "src/pages" });
  expect(moveOf(rows, "src", "ArrowRight")).toEqual({ to: "src/pages" });
  expect(moveOf(rows, "src/lib", "ArrowRight")).toBeNull();
  expect(moveOf(rows, "README.md", "ArrowRight")).toBeNull();
  expect(moveOf(rows, "src/main.ts", "ArrowLeft")).toEqual({ to: "src" });
  expect(moveOf(rows, "src", "ArrowLeft")).toEqual({ toggle: "src" });
  expect(moveOf(rows, "README.md", "ArrowLeft")).toBeNull();
  expect(moveOf(rows, "src", "End")).toEqual({ to: "README.md" });
  expect(moveOf(rows, "README.md", "Home")).toEqual({ to: "src" });
  expect(typedTo(rows, "src", "r")).toBe("README.md");
  expect(typedTo(rows, "README.md", "s")).toBe("src");
  expect(typedTo(rows, "src/main.ts", "ma")).toBe("src/main.ts");
  expect(typedTo(rows, "src", "zz")).toBeNull();
});

test("a folder with only one folder in it goes on to that one", () => {
  const f: Folders = new Map([["a", folder("b/")], ["c", folder("b/ d")], ["e", folder("f")]]);
  expect(["a", "c", "e", "g"].map((p) => onlyFolder(f, p))).toEqual(["a/b", null, null, null]);
});

test("what was searched for is marked in a name", () => {
  const at = (name: string, words: string) => pieces(name, words).map((p) => (p.hit ? `[${p.text}]` : p.text)).join("");
  expect(at("Checkout.tsx", "out")).toBe("Check[out].tsx");
  expect(at("CheckoutForm.test.tsx", "form check")).toBe("[Check]out[Form].test.tsx");
  expect(at("index.ts", "pages/in src")).toBe("[in]dex.ts");
  expect(at("aab.ts", "a ab")).toBe("[aab].ts");
  expect(at("İstanbul.txt", "stan")).toBe("İstanbul.txt");
  expect(at("a.ts", "  ")).toBe("a.ts");
});

test("a folder that can't be listed says why", () => {
  const f: Folders = new Map([["", folder("a/ b/ c/")], ["a", { list: [], more: false, why: "outside" }], ["b", { list: [], more: false, why: "failed" }], ["c", { list: [], more: false, why: "new" as "other" }]]);
  expect(rowsOf(f, new Set(["a", "b", "c"])).flatMap((r) => (r.kind === "note" ? [r.text] : []))).toEqual(["Leads out of this folder", "Couldn't be read", "Couldn't be read"]);
});

test("changed files that aren't there any more: only where the list of the folder says so", () => {
  const changed = ["src/main.ts", "src/pages/checkout.TSX", "src/pages/old.ts", "src/lib/x.ts", "src/lib/y.ts", "new/a.ts", "far/b.ts", "README.md", "gone.md"].map((path) => ({ path, add: 1, del: 0, busy: path === "src/lib/y.ts" }));
  const f: Folders = new Map([...FOLDERS, ["new", { list: [], more: false, why: "missing" }]]);
  // Of "src" not all is listed, of "far" nothing is known, and pi is still writing y.ts.
  expect([...deletedOf(changed, f)]).toEqual(["src/pages/old.ts", "src/lib/x.ts", "new/a.ts", "gone.md"]);
});

test("paths of steps, as people and pi write them", () => {
  const at = (what: string) => pathIn("~/projects/site", what);
  expect(at("src/a.ts")).toBe("src/a.ts");
  expect(at("./src//b/../a.ts")).toBe("src/a.ts");
  expect(at("/home/ada/projects/site/src/a.ts")).toBe("src/a.ts");
  expect(at("/Users/ada/projects/site/a.ts")).toBe("a.ts");
  expect(at("~/projects/site/a.ts")).toBe("a.ts");
  expect(pathIn("~/projects/site", "C:\\Users\\ada\\projects\\site\\src\\a.ts")).toBe("src/a.ts");
  expect(pathIn("/srv/site", "/srv/site/a.ts")).toBe("a.ts");
  for (const out of ["/tmp/a.ts", "../other/a.ts", "/home/ada/projects/site2/a.ts", "~/notes.md", "/home/ada/projects/site"]) expect(at(out)).toBeNull();
});

test("what pi changed: added up, the newest first, and not what failed", () => {
  const items = [step("edit", "a.ts", { add: 2, del: 1 }), step("read", "x.ts"), step("write", "src/b.ts", { add: 9 }), step("edit", "/home/ada/site/a.ts", { add: 3 }), step("edit", "c.ts", { state: "error" }), step("edit", "src/b.ts", { state: "running", add: 5 })];
  const changed = changedBy(items, "~/site");
  expect(changed).toEqual([{ path: "src/b.ts", add: 9, del: 0, busy: true }, { path: "a.ts", add: 5, del: 1, busy: false }]);
  expect([...marked(changed).folders]).toEqual(["src"]);
  expect(beside(changed, "a.ts")).toMatchObject({ at: 2, before: { path: "src/b.ts" }, after: null });
  expect(beside(changed, "x.ts")).toBeNull();
});

test("what is open: a few tabs, and the neighbour when one is closed", () => {
  let p = START;
  for (const x of ["a", "b", "c"]) p = openFile(p, x);
  expect(p).toMatchObject({ file: "c", front: true, tabs: ["a", "b", "c"] });
  p = openFile(p, "a");
  expect(p.tabs).toEqual(["a", "b", "c"]);
  for (let i = 0; i < TABS - 2; i++) p = openFile(p, `n${i}`);
  // The one that wasn't looked at for longest is gone.
  expect(p.tabs).toEqual(["a", "c", "n0", "n1", "n2"]);
  p = closeTab(openFile(p, "c"), "c");
  expect(p).toMatchObject({ file: "n0", tabs: ["a", "n0", "n1", "n2"] });
  expect(closeTab(p, "a").file).toBe("n0");
  for (const x of p.tabs) p = closeTab(p, x);
  expect(p).toMatchObject({ file: null, front: false, tabs: [], used: [] });
});

test("folders open and close, and all around a file at once", () => {
  expect(above("a/b/c.ts")).toEqual(["a", "a/b"]);
  expect([...unfold(START, "a/b/c.ts").open]).toEqual(["a", "a/b"]);
  expect([...unfold(START, "a/b", true).open]).toEqual(["a", "a/b"]);
  expect(toggleFolder(toggleFolder(START, "a"), "a").open.size).toBe(0);
  expect(tabNames(["a/index.ts", "b/c/index.ts", "x.ts"])).toEqual([{ path: "a/index.ts", name: "index.ts", dir: "a" }, { path: "b/c/index.ts", name: "index.ts", dir: "c" }, { path: "x.ts", name: "x.ts", dir: "" }]);
});

test("the tabs that fit: in their order, and the one that's shown in any case", () => {
  const widths = new Map([["a", 100], ["b", 100], ["c", 100]]);
  const fit = (room: number) => fitting(["a", "b", "c"], ["b", "c", "a"], widths, room);
  expect([300, 299, 100, 20].map(fit)).toEqual([["a", "b", "c"], ["a", "c"], ["a"], ["a"]]);
  expect(fitting(["a", "n"], ["a", "n"], widths, 100)).toEqual(["a", "n"]);
});

test("a long name keeps its end", () => {
  const to = (n: number) => (text: string) => text.length <= n;
  expect(shorten("TableHeaderWithSortAndFilter.tsx", to(20))).toBe("TableHeader…lter.tsx");
  expect(shorten("scale.test.ts", to(12))).toBe("sc…e.test.ts");
  expect(shorten("a-folder-with-a-long-name", to(12))).toBe("a-folde…name");
  expect(shorten(".a-very-long-hidden-name", to(3))).toBeNull();
  expect(shorten("scale.test.ts", to(10))).toBe("s….test.ts");
});

test("the folders of a path: the outer ones go first, the last one stays", () => {
  expect([100, 99, 49, 5].map((room) => left([20, 30, 50], room, 10))).toEqual([0, 1, 2, 2]);
  // With the sign in the place of the first, the second has no room either.
  expect(left([20, 30, 50], 85, 10)).toBe(2);
});
