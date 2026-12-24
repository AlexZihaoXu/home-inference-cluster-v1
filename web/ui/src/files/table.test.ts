import { expect, test } from "bun:test";
import { rowsOf } from "./table";

test("cells in quotes, other separators, a last line without its end", () => {
  expect(rowsOf('a,"b, ""c""\nd",e\r\n1,2,3')).toEqual([["a", 'b, "c"\nd', "e"], ["1", "2", "3"]]);
  expect(rowsOf("a;b;c\n1,5;2;3\n")).toEqual([["a", "b", "c"], ["1,5", "2", "3"]]);
  expect(rowsOf("a,b\tc\n", "\t")).toEqual([["a,b", "c"]]);
  expect(rowsOf("x\n".repeat(9), ",", 4)).toHaveLength(4);
  expect(rowsOf("")).toEqual([]);
});
