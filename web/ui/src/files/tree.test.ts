import { expect, test } from "bun:test";
import type { FileInfo } from "@/lib/api";
import { allFolders, canMove, movedTo, treeRows } from "./tree";

const file = (path: string): FileInfo => ({ path, id: `id-${path}`, size: 1, lines: 1, versions: false, v: 1, ask: null, deleted: false, at: 0, history: [] });
const files = ["b.md", "a10.md", "a9.md", "uploads/x.pdf", "uploads/old/y.md", "site/css/a.css", "site/index.html"].map(file);
const show = (root = "", closed: string[] = []) => treeRows(files, ["empty", "site", "uploads"], new Set(closed), root).map((r) => `${"  ".repeat(r.depth)}${r.name}${r.kind === "folder" ? `/ ${r.files}` : ""}`);

test("folders first, by name, with what's below them; closed ones keep it to themselves; uploads apart", () => {
  expect(show()).toEqual(["empty/ 0", "site/ 2", "  css/ 1", "    a.css", "  index.html", "a9.md", "a10.md", "b.md"]);
  expect(show("", ["site"])).toEqual(["empty/ 0", "site/ 2", "a9.md", "a10.md", "b.md"]);
  expect(show("uploads")).toEqual(["old/ 1", "  y.md", "x.pdf"]);
  expect(allFolders(files, ["empty"])).toEqual(["", "empty", "site", "site/css", "uploads", "uploads/old"]);
  expect(allFolders([file("a")], [])).toEqual([""]);
});

test("where something can go", () => {
  expect([canMove("a/b.md", ""), canMove("a/b.md", "a"), canMove("a", "a"), canMove("a", "a/c"), canMove("a", "ab"), canMove("b.md", "")]).toEqual([true, false, false, false, true, false]);
  expect([movedTo("a/b.md", ""), movedTo("a/b.md", "c/d")]).toEqual(["b.md", "c/d/b.md"]);
});
