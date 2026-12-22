import { describe, expect, test } from "bun:test";
import { isNumeric, tableCells } from "./table-cells";

type N = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: N[] };
const t = (v: string): N => ({ type: "text", value: v });
const cell = (tag: string, v: string, props: Record<string, unknown> = {}): N => ({ type: "element", tagName: tag, properties: props, children: [t(v)] });
const row = (...c: N[]): N => ({ type: "element", tagName: "tr", properties: {}, children: c });
const table = (head: N, ...body: N[]): N => ({
  type: "element", tagName: "table", properties: {},
  children: [{ type: "element", tagName: "thead", children: [head] }, { type: "element", tagName: "tbody", children: body }],
});
const classes = (n: N) => (n.properties?.className as string[] | undefined) ?? [];

describe("table cells", () => {
  test("numbers, prices, percentages and ranges", () => {
    for (const v of ["$549.99", "1,246", "+12%", "−3.5 %", "~40 ms", "$100–$130", "5.65×", "24 GB", "63.7 tok/s"]) expect(isNumeric(v)).toBe(true);
    for (const v of ["GGUF", "Yes", "2025-03-01", "v1.2.3", "about 40", "Alpha-7B"]) expect(isNumeric(v)).toBe(false);
  });

  test("a column of numbers is right-aligned, header included; text columns and aligned columns aren't", () => {
    const tb = table(
      row(cell("th", "Model"), cell("th", "Price (CAD)"), cell("th", "Change", { align: "left" }), cell("th", "Year")),
      row(cell("td", "Laptop King"), cell("td", "$549.99"), cell("td", "+12%"), cell("td", "2025")),
      row(cell("td", "Crucial"), cell("td", "—"), cell("td", "-3%"), cell("td", "soon")),
      row(cell("td", "Kingston"), cell("td", "$133.99"), cell("td", "0%"), cell("td", "2026")),
    );
    tableCells()(tb);
    const col = (k: number) => [tb.children![0]!.children![0]!, ...tb.children![1]!.children!].map((r) => classes(r.children![k]!).includes("cell-num"));
    expect(col(0)).toEqual([false, false, false, false]);
    expect(col(1)).toEqual([true, true, true, true]);
    expect(col(2)).toEqual([false, false, false, false]); // the Markdown said left
    expect(col(3)).toEqual([false, false, false, false]); // "soon" isn't a number
  });
});
