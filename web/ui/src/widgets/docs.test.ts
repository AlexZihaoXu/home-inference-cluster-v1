// The examples that the model can look up (server: tool-docs/widgets.md) have to be right.

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseAnswer } from "./parse";

const page = join(import.meta.dir, "../../../server/src/tool-docs/widgets.md");

// (Not there when only this folder is in the container.)
test.skipIf(!existsSync(page))("the examples in the model's page about widgets can be read without a problem", () => {
  const found = parseAnswer(readFileSync(page, "utf8"), true).flatMap((s) => (s.kind === "widget" ? [s] : []));
  expect(found.length).toBe(6);
  for (const w of found) expect(w.problems).toEqual([]);
});
