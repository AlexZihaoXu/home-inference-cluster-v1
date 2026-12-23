// The process that turns one fetched page into Markdown, started by pages.ts: a line of JSON and then the page's bytes on
// standard input, the result as JSON on standard output.

import { writeFileSync } from "node:fs";
import { extractPage } from "./extract.ts";

try {
  // When memory runs out, this is what has to go, not the app.
  writeFileSync("/proc/self/oom_score_adj", "1000");
} catch {
  // not on Linux
}
const input = await Bun.stdin.bytes();
const line = input.indexOf(10);
const { contentType, maxChars } = JSON.parse(new TextDecoder().decode(input.subarray(0, line))) as { contentType: string; maxChars: number };
let out: object;
try {
  out = { page: extractPage(input.subarray(line + 1), contentType, maxChars) };
} catch (err) {
  // (Not the error itself: it can hold parts of the page.)
  out = { error: err instanceof Error && err.message === "the page is not text" ? err.message : "the page could not be read" };
}
await Bun.write(Bun.stdout, JSON.stringify(out));
process.exit(0);
