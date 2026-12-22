// Reading a part of a file. truncateHead and the notices are adapted from pi's read tool (dist/core/tools/
// truncate.js and read.js of @earendil-works/pi-coding-agent 1.10.0, MIT; see ../../NOTICE).

export const READ_MAX_LINES = 2000;
export const READ_MAX_BYTES = 50 * 1024;

export const byteLength = (s: string) => Buffer.byteLength(s, "utf-8");
/** Lines as an editor counts them: a final newline doesn't start another. */
export function countLines(s: string): number {
  if (!s) return 0;
  let n = 1;
  for (let i = s.indexOf("\n"); i !== -1 && i < s.length - 1; i = s.indexOf("\n", i + 1)) n++;
  return n;
}

export function formatSize(bytes: number): string {
  return bytes < 1024 ? `${bytes}B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** The first lines that fit, whole lines only; `lines` is how many. */
function truncateHead(lines: readonly string[]): { text: string; lines: number; by: "lines" | "bytes" | null } {
  let bytes = 0;
  // A last empty line (the text ended with a newline) doesn't count as one more.
  const total = lines.length > 1 && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (i >= READ_MAX_LINES && i < total) return { text: lines.slice(0, i).join("\n"), lines: i, by: "lines" };
    bytes += byteLength(lines[i]!) + (i > 0 ? 1 : 0);
    if (bytes > READ_MAX_BYTES) return { text: lines.slice(0, i).join("\n"), lines: i, by: "bytes" };
  }
  return { text: lines.join("\n"), lines: total, by: null };
}

/** What `read` answers: the lines from `offset` (1-indexed), at most `limit`, and how to go on when there's more. */
export function readLines(content: string, offset?: number, limit?: number): string {
  const all = content.split("\n");
  const start = offset ? Math.max(0, Math.floor(offset) - 1) : 0;
  const first = start + 1;
  if (start >= all.length) throw new Error(`Offset ${offset} is beyond end of file (${all.length} lines total)`);
  const end = limit === undefined ? all.length : Math.min(start + Math.max(0, Math.floor(limit)), all.length);
  const cut = truncateHead(all.slice(start, end));
  if (cut.by && cut.lines === 0) {
    // pi points at the shell here; there is none, so the start of the line has to do.
    const line = all[start]!;
    return `${line.slice(0, 20_000).toWellFormed()}\n\n[Line ${first} is ${formatSize(byteLength(line))}, over the ${formatSize(READ_MAX_BYTES)} limit; only its start is shown.${first < all.length ? ` Use offset=${first + 1} to continue.` : ""}]`;
  }
  if (cut.by) {
    const last = first + cut.lines - 1;
    return `${cut.text}\n\n[Showing lines ${first}-${last} of ${all.length}${cut.by === "bytes" ? ` (${formatSize(READ_MAX_BYTES)} limit)` : ""}. Use offset=${last + 1} to continue.]`;
  }
  if (end < all.length && limit !== undefined) return `${cut.text}\n\n[${all.length - end} more lines in file. Use offset=${end + 1} to continue.]`;
  return cut.text;
}
