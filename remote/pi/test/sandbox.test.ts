// Scripts for helpers in the real codemode of pi. pi isn't installed here, so this only runs where PI_PACKAGE says where it is:
// the folder of @earendil-works/pi-coding-agent. The same with a pretend one is in workflow.test.ts.

import { test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import "./pi.ts";
const { capture } = await import("../hic-subagents/src/sandbox.ts"), { checks } = await import("./sandbox-checks.ts");

const place = process.env.PI_PACKAGE ?? "", there = place !== "" && existsSync(join(place, "dist", "index.js"));
const tool = there ? capture(await import(join(place, "dist", "index.js"))) : undefined;
for (const [name, f] of checks) test.skipIf(!tool)(name, async () => { await f(tool!); }, 120_000);
