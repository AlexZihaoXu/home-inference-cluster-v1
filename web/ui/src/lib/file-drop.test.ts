import { expect, test } from "bun:test";
import { draggedFiles } from "./file-drop";

const dt = (types: string[], items: Array<[string, string]> = []) => ({ types, items: items.map(([kind, type]) => ({ kind, type })) }) as unknown as DataTransfer;

test("only files count, and images are told from other files", () => {
  expect(draggedFiles(null)).toBeNull();
  expect(draggedFiles(dt(["text/plain"], [["string", "text/plain"]]))).toBeNull();
  expect(draggedFiles(dt(["Files"], [["file", "image/png"]]))).toBe("images");
  expect(draggedFiles(dt(["Files"], [["file", "application/pdf"], ["file", "image/jpeg"]]))).toBe("images");
  expect(draggedFiles(dt(["Files"], [["file", "application/pdf"]]))).toBe("other");
  expect(draggedFiles(dt(["Files"], [["file", ""]]))).toBe("images"); // HEIC often has no type
  expect(draggedFiles(dt(["Files"]))).toBe("images"); // some browsers tell nothing before the drop
});
