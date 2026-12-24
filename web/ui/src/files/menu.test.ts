import { expect, test } from "bun:test";
import type { FileInfo, UploadView } from "@/lib/api";
import { type About, menuOf } from "./menu";

const file = (o: Partial<FileInfo> = {}): FileInfo => ({ path: "a.md", id: "a", size: 10, lines: 2, versions: false, v: 1, ask: null, deleted: false, at: 0, history: [], ...o });
const upload = (way: UploadView["way"]): UploadView => ({ id: "u", way, label: "x", about: "x", mime: "x" });
const show = (about: About, o: Partial<Parameters<typeof menuOf>[1]> = {}) =>
  menuOf(about, { open: false, busy: false, incognito: false, images: true, ...o }).map((g) => g.map((l) => (l.disabled ? `(${l.label})` : l.label)).join(", "));

test("the model's files", () => {
  expect(show({ kind: "file", file: file() })).toEqual(["Open, Download, Copy text, Share, Save to artifacts", "Rename, Move to…", "Delete"]);
  expect(show({ kind: "file", file: file() }, { open: true, busy: true, incognito: true })).toEqual(["Close, Download, Copy text", "(Rename), (Move to…)", "(Delete)"]);
  expect(show({ kind: "file", file: file(), writing: true }, { busy: true })).toEqual(["Open, (Download), (Copy text), (Share), (Save to artifacts)", "(Rename), (Move to…)", "(Delete)"]);
  expect(show({ kind: "file", file: file({ deleted: true }) })).toEqual(["Open, Download, Copy text"]);
});

test("uploads: never shared; the text only when it comes whole; a picture as a picture", () => {
  expect(show({ kind: "file", file: file({ upload: upload("text") }) })).toEqual(["Open, Download, Copy text", "Rename, Move to…", "Delete"]);
  expect(show({ kind: "file", file: file({ upload: upload("text"), size: 60_000 }) })[0]).toBe("Open, Download");
  expect(show({ kind: "file", file: file({ upload: upload("text"), lines: 2001 }) })[0]).toBe("Open, Download");
  for (const way of ["binary", "document"] as const) expect(show({ kind: "file", file: file({ upload: upload(way) }) })[0]).toBe("Open, Download");
  expect(show({ kind: "file", file: file({ upload: upload("picture") }) })[0]).toBe("Open, Download, Copy image");
  expect(show({ kind: "file", file: file({ upload: upload("picture") }) }, { images: false })[0]).toBe("Open, Download");
});

test("pictures that aren't files: Python's, photos from the web, the large view", () => {
  expect(show({ kind: "picture", src: "/a", save: "/a?save" })).toEqual(["Open, Download, Copy image"]);
  expect(show({ kind: "picture", src: "/a", save: "/a?save" }, { open: true, busy: true })).toEqual(["Close, Download, Copy image"]);
  expect(show({ kind: "picture", src: "/a" })).toEqual(["Open, Copy image"]);
  expect(show({ kind: "picture", src: "/a" }, { images: false })).toEqual(["Open"]);
});

test("folders, what is no longer a file, and what isn't sent yet", () => {
  expect(show({ kind: "folder", path: "x", name: "x", files: 1 })).toEqual(["New folder in it, Rename, Move to…", "Delete"]);
  expect(show({ kind: "sent", id: "u", picture: false }, { open: null })).toEqual(["Download"]);
  expect(show({ kind: "sent", id: "u", picture: true })).toEqual(["Open, Download, Copy image"]);
  expect(show({ kind: "waiting", failed: false })).toEqual(["Remove"]);
  expect(show({ kind: "waiting", failed: true })).toEqual(["Try again, Remove"]);
});
