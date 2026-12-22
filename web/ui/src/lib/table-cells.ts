// Table cells (INF-1 r11), as a rehype step after sanitize and harden:
// - short cells ("Alpha-7B", "2025-03") don't wrap: a squeezed table otherwise breaks them at the hyphen;
// - a column whose cells are all numbers, prices or percentages is right-aligned, when the Markdown gives
//   the column no alignment of its own (like ChatGPT's tables).

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[] };
const textOf = (n: HastNode): string => (n.type === "text" ? (n.value ?? "") : (n.children ?? []).map(textOf).join(""));
const addClass = (n: HastNode, c: string) => {
  const cls = n.properties?.className;
  n.properties = { ...n.properties, className: [...(Array.isArray(cls) ? cls : cls ? [cls] : []), c] };
};
const elements = (n: HastNode, tag: string) => (n.children ?? []).filter((c) => c.type === "element" && c.tagName === tag);

/** A number, price, percentage or range of them: "$549.99", "+12%", "−3.5 %", "1,246", "~40 ms", "$100–$130", "5.65×". */
const NUM = /^[~≈<>≤≥+\-−]?\s*[$€£¥]?\s*\d[\d,  ]*(\.\d+)?\s*(%|×|x|[kKMBT]|ms|s|[KMGT]B|tok\/s)?(\s*[–-]\s*[$€£¥]?\s*\d[\d,]*(\.\d+)?\s*(%|×|x|[kKMBT]|ms|s|[KMGT]B)?)?$/;
/** Cells that don't decide a column either way. */
export const NO_VALUE = /^(|—|–|-|n\/a|N\/A)$/;

export function isNumeric(text: string): boolean {
  return NUM.test(text.trim());
}

function alignNumbers(table: HastNode) {
  const sections = [...elements(table, "thead"), ...elements(table, "tbody")];
  const rows = sections.flatMap((s) => elements(s, "tr"));
  const head = elements(table, "thead").flatMap((s) => elements(s, "tr"));
  const body = rows.filter((r) => !head.includes(r));
  if (body.length === 0) return;
  const cells = (r: HastNode) => (r.children ?? []).filter((c) => c.type === "element" && (c.tagName === "td" || c.tagName === "th"));
  const cols = Math.max(...rows.map((r) => cells(r).length));
  for (let k = 0; k < cols; k++) {
    const column = rows.map((r) => cells(r)[k]).filter((c): c is HastNode => !!c);
    if (column.some((c) => c.properties?.align || c.properties?.style)) continue; // aligned in the Markdown
    const values = body.map((r) => cells(r)[k]).filter((c): c is HastNode => !!c).map((c) => textOf(c).trim());
    const filled = values.filter((v) => !NO_VALUE.test(v));
    if (filled.length === 0 || !filled.every(isNumeric)) continue;
    column.forEach((c) => addClass(c, "cell-num"));
  }
}

export function tableCells() {
  const walk = (n: HastNode) => {
    if ((n.tagName === "td" || n.tagName === "th") && textOf(n).trim().length <= 20) addClass(n, "cell-nowrap");
    if (n.tagName === "table") alignNumbers(n);
    n.children?.forEach(walk);
  };
  return (tree: HastNode) => walk(tree);
}
