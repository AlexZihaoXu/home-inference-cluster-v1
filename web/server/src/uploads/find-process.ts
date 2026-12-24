// The process that looks for words in files, started by find.ts: the job as JSON on standard input, what was found as JSON on
// standard output. It reads only the files it's told.

import { readFileSync, writeFileSync } from "node:fs";
import { Finder, type Places, type Query } from "../files/find.ts";

export interface Job { query: Query; files: Array<{ path: string; content?: string; file?: string; binary?: boolean; places?: Places }> }

try {
  // When memory runs out, this is what has to go, not the app.
  writeFileSync("/proc/self/oom_score_adj", "1000");
} catch {
  // not on Linux
}
const job = JSON.parse(await Bun.stdin.text()) as Job;
let out: object;
try {
  const finder = new Finder(job.query);
  for (const f of job.files) {
    if (f.content !== undefined) {
      if (job.query.mode === "hex") finder.binary(f.path, Buffer.from(f.content, "utf-8"));
      else finder.text(f.path, f.content);
      continue;
    }
    const bytes = readFileSync(f.file!);
    if (f.binary || job.query.mode === "hex") finder.binary(f.path, bytes);
    else finder.text(f.path, bytes.toString("utf-8"), f.places);
  }
  out = { found: finder.found };
} catch {
  out = { error: "The files could not be searched." };
}
await Bun.write(Bun.stdout, JSON.stringify(out));
process.exit(0);
