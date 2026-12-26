// grep, find and ls as commands, in a real shell.

import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quoted, SEARCH } from "../hic-subagents/src/search.ts";

const dir = mkdtempSync(join(tmpdir(), "hic-search-"));
for (const d of ["src/deep", "node_modules/x", ".git", "it's here"]) mkdirSync(join(dir, d), { recursive: true });
for (const [f, t] of [["src/a.ts", "one $(touch hacked) two\nThree\n"], ["src/deep/b.test.ts", "one\n"], ["src/c.js", "one"], ["node_modules/x/a.ts", "one"], [".git/a.ts", "one"], ["it's here/d.ts", "it's"], [".env", "x"]] as const) writeFileSync(join(dir, f), t);
afterAll(() => rmSync(dir, { recursive: true }));
const run = (name: string, a: object) => { const r = Bun.spawnSync(["/bin/bash", "-c", SEARCH[name]!.command(a)], { cwd: dir, env: { ...process.env, HOME: dir, LC_ALL: "C" } }); expect(r.stderr.toString()).toBe(""); return r.stdout.toString().trim().split("\n").filter(Boolean).sort(); };

test.if(process.platform !== "win32")("each finds what it should, and nothing in a pattern or a name is run", () => {
  expect(run("grep", { pattern: "^one", glob: "*.ts" })).toEqual(["./src/a.ts:1:one $(touch hacked) two", "./src/deep/b.test.ts:1:one"]);
  expect(run("grep", { pattern: "$(touch hacked)", literal: true, path: "src" })).toEqual(["src/a.ts:1:one $(touch hacked) two"]);
  expect(run("grep", { pattern: "three", ignoreCase: true, path: "~/src/a.ts" })[0]).toEndWith("Three");
  expect(run("grep", { pattern: "'; touch hacked; '", path: "it's here" })).toEqual([]);
  expect(run("grep", { pattern: "-e", path: "src", limit: 1 })).toEqual([]);
  expect(run("find", { pattern: "*.ts" })).toEqual(["./it's here/d.ts", "./src/a.ts", "./src/deep/b.test.ts"]);
  expect(run("find", { pattern: "**/*.ts", path: "src", limit: 1 })).toHaveLength(1);
  expect(run("find", { pattern: "src/**/*.ts" })).toEqual(["./src/a.ts", "./src/deep/b.test.ts"]);
  expect(run("ls", {})).toEqual([".env", ".git/", "it's here/", "node_modules/", "src/"]);
  expect(run("ls", { path: "src" })).toEqual(["a.ts", "c.js", "deep/"]);
  expect(run("ls", {})).not.toContain("hacked");
  expect(quoted("a'b")).toBe("'a'\\''b'");
});
