// Renders the formulas remark-math found (INF-1 r9), in place of @streamdown/math's rehype step.
// KaTeX itself (lib/katex-render.ts) is loaded on demand (lib/math-loader.ts); smooth streaming and the
// chat loader wait for it, so formulas normally never show before it's there. If one does (a race),
// it shows its source until KaTeX arrives and the reply renders again.
// - Broken or unsupported LaTeX shows its source, quietly (no red error).
// Runs after sanitize and harden (Streamdown appends it after our rehype plugins); its output is
// KaTeX's own markup plus our wrapper, never anything from the reply as HTML.

import { mathRenderer } from "./math-loader";

type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] };

const textOf = (n: HNode): string => (n.type === "text" ? (n.value ?? "") : (n.children ?? []).map(textOf).join(""));
const classes = (n: HNode): string[] => {
  const c = n.properties?.className;
  return Array.isArray(c) ? (c as string[]) : typeof c === "string" ? c.split(" ") : [];
};

/** The element that replaces one formula. */
export function formulaNode(tex: string, display: boolean): HNode {
  const r = mathRenderer();
  const rendered = r ? r.renderTex(tex, display) : null;
  const className = ["math", display ? "math-display" : "math-inline"];
  if (!rendered) {
    // Its source, as the model wrote it (without delimiters), in the muted code style.
    return {
      type: "element",
      tagName: display ? "div" : "span",
      properties: r
        ? { className: [...className, "math-error"], dataTex: tex, title: "This formula couldn't be shown" }
        : { className: [...className, "math-error", "math-pending"], dataTex: tex },
      children: [{ type: "text", value: tex }],
    };
  }
  return { type: "element", tagName: display ? "div" : "span", properties: { className, dataTex: tex }, children: rendered };
}

/** rehype step: replace code.language-math (inline) and pre > code.language-math (display). */
export function rehypeMath() {
  const walk = (parent: HNode) => {
    const kids = parent.children;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) {
      const n = kids[i]!;
      if (n.type !== "element") continue;
      if (n.tagName === "pre") {
        const code = n.children?.find((c) => c.type === "element" && c.tagName === "code");
        if (code && classes(code).includes("language-math")) {
          kids[i] = formulaNode(textOf(code).replace(/\n$/, ""), true);
          continue;
        }
      }
      if (n.tagName === "code" && classes(n).includes("language-math")) {
        kids[i] = formulaNode(textOf(n), false);
        continue;
      }
      walk(n);
    }
  };
  return (tree: HNode) => walk(tree);
}
