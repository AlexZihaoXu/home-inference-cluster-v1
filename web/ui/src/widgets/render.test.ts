// render-check.tsx loads the message component and stands in for parts of the browser and React. Both
// would stay for the test files after it, so it runs in a process of its own.

import { expect, test } from "bun:test";
import { join } from "node:path";

test("every sample draws, at many points while it's written (render-check.tsx)", async () => {
  const p = Bun.spawn(["bun", "test", "./src/widgets/render-check.tsx"], { cwd: join(import.meta.dir, "../.."), stdout: "pipe", stderr: "pipe" });
  const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
  if ((await p.exited) !== 0) throw new Error(out.slice(-4000));
  expect(out).toMatch(/\b1[6-9] pass|\b[2-9]\d pass/);
}, 120_000);
