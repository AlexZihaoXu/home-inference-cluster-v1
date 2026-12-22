// segments-check.tsx loads the message component and stands in for parts of the browser and React. Both would leak into
// other test files (KaTeX loaded early, React's module replaced), so it runs in a process of its own.

import { join } from "node:path";
import { expect, test } from "bun:test";

test("a text drawn in parts looks like the whole (segments-check.tsx)", async () => {
  const p = Bun.spawn(["bun", "test", "./src/components/segments-check.tsx"], { cwd: join(import.meta.dir, "../.."), stdout: "pipe", stderr: "pipe" });
  const [code, err] = await Promise.all([p.exited, new Response(p.stderr).text()]);
  if (code !== 0) console.error(err.slice(-6000));
  else console.log(err.split("\n").filter((l) => / (pass|fail)$|expect\(\)/.test(l)).join(","));
  expect(code).toBe(0);
}, 600_000);
