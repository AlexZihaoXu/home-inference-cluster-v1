import { expect, test } from "bun:test";
import { hasHeading, narrowHex, numberColumns, rowsOf } from "./table";

test("cells in quotes, other separators, a last line without its end", () => {
  expect(rowsOf('a,"b, ""c""\nd",e\r\n1,2,3')).toEqual([["a", 'b, "c"\nd', "e"], ["1", "2", "3"]]);
  expect(rowsOf("a;b;c\n1,5;2;3\n")).toEqual([["a", "b", "c"], ["1,5", "2", "3"]]);
  expect(rowsOf("a,b\tc\n", "\t")).toEqual([["a,b", "c"]]);
  expect(rowsOf("x\n".repeat(9), ",", 4)).toHaveLength(4);
  expect(rowsOf("")).toEqual([]);
});

test("a first row that is data is no heading", () => {
  const h = (text: string) => hasHeading(rowsOf(text));
  expect(h("order,date,item,price\norder 1,2026-12-01,tea,12.50\norder 2,2026-12-02,tea,3\n")).toBe(true);
  expect(h("order 1,2026-12-01,tea,12.50\norder 2,2026-12-02,tea,3\n")).toBe(false);
  expect(h("Country,2024,2025\nCanada,12,13\nPeru,4,5\n")).toBe(true);
  expect(h("2024,5\n2025,6\n")).toBe(false);
  expect(h("name,city\nAna,Lima\nBo,Oslo\n")).toBe(true);
  expect(h("Ana,Lima\nBo,Lima\n")).toBe(false); // Lima again: a value like the others
  expect(h("a,b\n")).toBe(false);
  expect(h("total,\nx,5\ny,-\n")).toBe(true);
});

test("numbers go to the right, also with a formula beside them", () => {
  expect(numberColumns(rowsOf("a,1,$5.00,2026-01-01,\nb,2.5,–,2026-01-02,\n"))).toEqual([false, true, true, false, false]);
  expect(numberColumns([["12 {=A1*2}"], [""], ["7"]])).toEqual([true]);
});

test("hex in rows of 8", () => {
  const row = (at: string, hex: string, words: string) => `${at}  ${hex.padEnd(47)}  ${words}`;
  expect(narrowHex([row("00000016", "4d 5a 90 00 03 00 00 00 04 00 00 00 ff ff 00 41", "MZ.............A"), row("00000032", "41 42", "AB")].join("\n")).split("\n")).toEqual([
    "00000016  4d 5a 90 00 03 00 00 00  MZ......", "00000024  04 00 00 00 ff ff 00 41  .......A", "00000032  41 42                    AB",
  ]);
});
