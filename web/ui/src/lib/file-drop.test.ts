import { expect, test } from "bun:test";
import { draggedFiles } from "./file-drop";

test("only files count", () => {
  expect(draggedFiles(null)).toBe(false);
  expect(draggedFiles({ types: ["text/plain"] })).toBe(false);
  expect(draggedFiles({ types: ["Files"] })).toBe(true);
  expect(draggedFiles({ types: ["text/uri-list", "Files"] })).toBe(true);
});
