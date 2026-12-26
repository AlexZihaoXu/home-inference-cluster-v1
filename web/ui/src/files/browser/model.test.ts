import { expect, test } from "bun:test";
import type { FileInfo } from "@/lib/api";
import { chatFound, chatItems, type Item, LOOK, lookOf, sortBy, sorted, twoLines, wayTo } from "./model";

const file = (path: string, more: Partial<FileInfo> = {}): FileInfo => ({ path, title: null, id: path, size: 100, lines: 10, versions: false, v: 1, ask: null, deleted: false, at: 0, history: [], ...more });
const FILES = [file("uploads/photo.png", { upload: { id: "u1", way: "picture", label: "PNG", about: "", mime: "image/png" }, lines: 0, size: 2000, at: 5 }), file("a10.md", { at: 3, size: 5 }), file("a9.md", { at: 9 }), file("site/index.html", { title: "The site" }), file("site/css/main.css"), file("uploads/old/log.txt")];

test("a folder's items: folders first, with how much is in them, then files, with numbers as numbers", () => {
  const items = sorted(chatItems(FILES, ["empty"], ""), LOOK, ["name"]);
  expect(items.map((i) => [i.name, i.line])).toEqual([["empty", "0 items"], ["site", "2 items"], ["a9.md", "10 lines"], ["a10.md", "10 lines"]]);
  expect(chatItems(FILES, [], "uploads").map((i) => [i.path, i.picture ?? ""])).toEqual([["uploads/old", ""], ["uploads/photo.png", "/api/attachments/u1"]]);
  expect(chatItems(FILES, [], "site").map((i) => i.name)).toEqual(["css", "The site"]);
});
test("sorting: the same once more turns it round, and what isn't known here is by name", () => {
  const items: Item[] = [{ key: "f", path: "f", name: "f", folder: true, kind: "" }, { key: "a", path: "a", name: "a", folder: false, kind: "Text", size: 1, date: 2 }, { key: "b", path: "b", name: "b", folder: false, kind: "Code", size: 3, date: 1 }];
  const order = (l: typeof LOOK, can = ["name", "kind", "date", "size"] as const) => sorted(items, l, can).map((i) => i.name).join("");
  const size = sortBy(LOOK, "size");
  expect([order(LOOK), order(sortBy(LOOK, "name")), order(size), order(sortBy(size, "size")), order(sortBy(LOOK, "kind")), order(sortBy(LOOK, "date"))]).toEqual(["fab", "fba", "fba", "fab", "fba", "fab"]);
  expect(sorted(items, { ...LOOK, by: "date", turned: true }, ["name"]).map((i) => i.name).join("")).toBe("fab");
});
test("what was kept on the device, also when it's nonsense", () => {
  expect([lookOf(null), lookOf("no"), lookOf("null"), lookOf('{"view":"list","by":"size","turned":true}'), lookOf('{"view":"x","by":"x"}')]).toEqual([LOOK, LOOK, LOOK, { view: "list", by: "size", turned: true }, LOOK]);
});
test("a name in two lines: between words if it fits so, and what is too long keeps its end", () => {
  const fits = (n: number) => (s: string) => s.length <= n;
  expect(twoLines("api.ts", fits(12))).toEqual(["api.ts"]);
  expect(twoLines("export-to-csv.ts", fits(12))).toEqual(["export-to-", "csv.ts"]);
  expect(twoLines("TableHeaderWithSort.tsx", fits(14))).toEqual(["TableHeader", "WithSort.tsx"]);
  expect(twoLines("abcdefghijklmnopqrst.txt", fits(14))).toEqual(["abcdefghijklmn", "opqrst.txt"]);
  const [a, b] = twoLines("a-file-with-quite-a-long-name-that-has-to-be-shortened.txt", fits(14));
  expect(a).toBe("a-file-with-");
  expect(b).toMatch(/^quite.*…ened\.txt$/);
  expect(b!.length).toBeLessThanOrEqual(14);
});
test("the folders one is in, without the uploads and without what is gone", () => {
  expect([wayTo(FILES, [], "site/css"), wayTo(FILES, [], "uploads/old"), wayTo(FILES, [], "site/js/deep"), wayTo(FILES, [], "")]).toEqual([["site", "site/css"], ["uploads/old"], ["site"], []]);
});
test("a search goes over names, titles and folders", () => {
  expect(chatFound(FILES, [], "site").map((i) => i.path)).toEqual(["site/css", "site", "site/css/main.css", "site/index.html"]);
  expect(chatFound(FILES, [], "THE html").map((i) => [i.path, i.about])).toEqual([["site/index.html", "site, index.html, 10 lines"]]);
  expect(chatFound(FILES, [], "photo")[0]!.about).toStartWith("Uploads, PNG");
});
