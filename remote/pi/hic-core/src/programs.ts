// What a program has written: its last lines as people read them, and the log files that are left of it. Running one: hic-background-tasks/src/programs.ts.

import { lstatSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plain } from "./protocol.ts";

const FOLDER = /^hic-bg-[A-Za-z0-9]{6}$/;
/** Takes away the folders of a pi that hasn't written for so long. */
export function clearLogs(olderMs: number, root = tmpdir()): void {
  try {
    for (const n of readdirSync(root)) {
      if (!FOLDER.test(n)) continue;
      const dir = join(root, n);
      try {
        const s = lstatSync(dir);
        if (!s.isDirectory() || (process.getuid && s.uid !== process.getuid())) continue;
        const files = readdirSync(dir).filter((f) => /^bg-\d+(?:\.matches)?(?:\.before)?\.log$/.test(f)).map((f) => join(dir, f));
        if (Date.now() - Math.max(s.mtimeMs, ...files.map((f) => lstatSync(f).mtimeMs)) < olderMs) continue;
        for (const f of files) rmSync(f, { force: true });
        rmdirSync(dir);
      } catch { /* somebody else's, or in use */ }
    }
  } catch { /* no such folder */ }
}

/** The last lines as they'd be read: no colors, and of a line that was written over only what it is now. */
export function lines(text: string, most: number, width = 200): string[] {
  const all = plain(text.replace(/\r+\n/g, "\n").replace(/[^\n]*\r(?=[^\n])/g, "")).replace(/\t/g, "    ").split("\n").map((l) => l.trimEnd());
  while (all.length > 0 && all.at(-1) === "") all.pop();
  return all.slice(-most).map((l) => (l.length > width ? `${l.slice(0, width - 1)}…` : l));
}
