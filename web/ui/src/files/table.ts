// The rows of a csv or tsv text, for its preview.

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
