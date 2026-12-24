// Counting lines, and sizes in words for the model.

/** Lines in one answer of `read`, and bytes (as pi's read tool has them). */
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
/** 48210 → "48,210". */
export const int = (n: number) => n.toLocaleString("en-US");
