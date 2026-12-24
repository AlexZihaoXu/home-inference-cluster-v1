// The rows of a csv or tsv text, of a sheet, and of bytes as hex, for their previews.

import { isNumeric, NO_VALUE } from "@/lib/table-cells";

/** What stands between the columns, from the first line. */
function guess(text: string): string {
  const line = text.slice(0, 10_000).split("\n", 1)[0]!;
  const count = (c: string) => line.split(c).length;
  return [",", ";", "\t", "|"].reduce((best, c) => (count(c) > count(best) ? c : best));
}

/** At most `most` rows. A cell in quotes can hold the separator, line ends and "" for a quote. */
export function rowsOf(text: string, separator: string = guess(text), most = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < most; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === separator) {
      row.push(cell);
      cell = "";
    } else if (c === "\n") {
      row.push(cell.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (rows.length < most && (cell || row.length)) rows.push([...row, cell]);
  return rows;
}

const DATE = /^\d{4}-\d{1,2}(-\d{1,2})?([T ]\d{1,2}:\d{2}.*)?$|^\d{1,2}[./]\d{1,2}[./]\d{2,4}$|^\d{1,2}:\d{2}(:\d{2})?$/;
const YEAR = /^(19|20)\d\d$/;
/** A value whose kind can be told; other texts can be anything. */
const isValue = (s: string) => DATE.test(s.trim()) || isNumeric(s);

export const columnsOf = (rows: readonly string[][]) => rows.reduce((n, r) => Math.max(n, r.length), 0);
/** Enough to tell what a column holds. */
const LOOK = 60;
const column = (rows: readonly string[][], k: number) => rows.slice(0, LOOK).map((r) => (r[k] ?? "").trim()).filter((v) => !NO_VALUE.test(v));

/** Whether the first row names the columns. Not when it has a number or a date where the rows below have them too. */
export function hasHeading(rows: readonly string[][]): boolean {
  const [first, ...rest] = rows;
  if (!first || !rest.length || first.some((c) => c.length > 80)) return false;
  if (first.every((c) => !c.trim())) return false;
  const kinds = first.map((_, k) => column(rest, k)).map((v) => v.length > 0 && v.every(isValue));
  const typed = first.map((c) => c.trim()).filter((c, k) => kinds[k] && c);
  if (!typed.length) return new Set(first).size === first.length && !first.some((c, k) => c && column(rest, k).includes(c.trim()));
  // Years side by side name columns, too: 2024, 2025, 2026.
  if (typed.length > 1 && typed.every((c) => YEAR.test(c)) && typed.every((c, i) => i === 0 || Number(c) !== Number(typed[i - 1]))) return true;
  return !typed.some(isValue);
}

/** Which columns stand to the right: those that hold only numbers, as in answers (lib/table-cells). */
export function numberColumns(rows: readonly string[][]): boolean[] {
  return Array.from({ length: columnsOf(rows) }, (_, k) => {
    const v = column(rows, k).map((c) => c.replace(/ \{=.*\}$/, "")).filter(Boolean);
    return v.length > 0 && v.every(isNumeric);
  });
}

/** Rows of 16 bytes as rows of 8 with a shorter place, where there is less room: 40 letters, which fit the narrowest panel. */
export function narrowHex(text: string): string {
  return text.split("\n").flatMap((line) => {
    const m = /^(\d{8})  (.{47})  (.*)$/.exec(line);
    if (!m) return [line];
    const [, at, hex, words] = m as unknown as [string, string, string, string];
    const half = (i: 0 | 1) => `${String(Number(at) + i * 8).padStart(4, "0")}  ${hex.slice(i * 24, i * 24 + 23).padEnd(23)}  ${words.slice(i * 8, i * 8 + 8)}`;
    return words.length > 8 ? [half(0), half(1)] : [half(0)];
  }).join("\n");
}
