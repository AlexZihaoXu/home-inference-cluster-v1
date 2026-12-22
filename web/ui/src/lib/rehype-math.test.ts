import { beforeAll, describe, expect, test } from "bun:test";
import { renderTex } from "./katex-render";
import { mathRenderer } from "./math-loader";
import { formulaNode, rehypeMath } from "./rehype-math";

test("before KaTeX is loaded, a formula shows its source (pending)", () => {
  expect(mathRenderer()).toBeNull();
  const n = formulaNode("x^2", false) as N;
  expect(n.properties!.className).toEqual(["math", "math-inline", "math-error", "math-pending"]);
});

type N = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: N[] };
const all = (n: N): N[] => [n, ...(n.children ?? []).flatMap(all)];
const text = (n: N): string => (n.type === "text" ? n.value! : (n.children ?? []).map(text).join(""));

describe("rehypeMath", () => {
  beforeAll(async () => {
    const { loadMath } = await import("./math-loader");
    await loadMath();
  });

  test("inline code.language-math and display pre > code.language-math", () => {
    const tree: N = {
      type: "root",
      children: [
        { type: "element", tagName: "p", children: [{ type: "element", tagName: "code", properties: { className: ["language-math"] }, children: [{ type: "text", value: "x^2" }] }] },
        { type: "element", tagName: "pre", children: [{ type: "element", tagName: "code", properties: { className: ["language-math"] }, children: [{ type: "text", value: "E = mc^2\n" }] }] },
      ],
    };
    rehypeMath()(tree);
    const p = tree.children![0]!.children![0]!;
    expect(p.tagName).toBe("span");
    expect(p.properties!.className).toEqual(["math", "math-inline"]);
    expect(p.properties!.dataTex).toBe("x^2");
    const d = tree.children![1]!;
    expect(d.tagName).toBe("div");
    expect(d.properties!.className).toEqual(["math", "math-display"]);
    expect(d.properties!.dataTex).toBe("E = mc^2");
    expect(all(d).some((n) => (n.properties?.className as string[] | undefined)?.includes("katex-display"))).toBe(true);
  });

  test("broken LaTeX shows its source quietly", () => {
    const n = formulaNode("\\frac{1}{", false) as N;
    expect(n.properties!.className).toEqual(["math", "math-inline", "math-error"]);
    expect(text(n)).toBe("\\frac{1}{");
    expect(JSON.stringify(n)).not.toContain("#cc0000");
  });

  test("no links, no HTML from formulas (trust: false)", () => {
    for (const tex of ["\\href{https://evil.example}{x}", "\\url{https://evil.example}", "\\htmlClass{x}{y}", "\\includegraphics{a.png}"]) {
      const n = formulaNode(tex, false) as N;
      const s = JSON.stringify(n);
      expect(all(n).some((m) => m.tagName === "a" || m.tagName === "img")).toBe(false);
      expect(s).not.toContain('"href"');
    }
  });

  test("macro expansion is limited", () => {
    const n = formulaNode("\\def\\a{\\a\\a}\\a", false) as N;
    expect((n.properties!.className as string[]).includes("math-error")).toBe(true);
  });

  test("the cache hands out copies", () => {
    const a = renderTex("y = x", false)!;
    const b = renderTex("y = x", false)!;
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a[0]).not.toBe(b[0]);
  });
});

describe("equation numbers", () => {
  test("numbered environments render without (1), unless there's a \\tag", async () => {
    const { unnumbered } = await import("./katex-render");
    expect(unnumbered("\\begin{align}a&=b\\end{align}")).toBe("\\begin{align*}a&=b\\end{align*}");
    expect(unnumbered("\\begin{align}a&=b \\tag{3}\\end{align}")).toBe("\\begin{align}a&=b \\tag{3}\\end{align}");
    for (const env of ["equation", "align", "alignat", "gather"]) {
      const body = env === "alignat" ? "{2}a&=b&c&=d" : env === "equation" ? "a=b" : env === "eqnarray" ? "a&=&b" : "a&=b";
      const tex = `\\begin{${env}}${body}\\end{${env}}`;
      const n = renderTex(tex, true);
      expect(n === null ? `${env}: failed` : JSON.stringify(n).includes('"eqn-num"') ? `${env}: numbered` : "ok").toBe("ok");
    }
  });
});
