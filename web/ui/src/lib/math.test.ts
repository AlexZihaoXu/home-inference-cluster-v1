import { describe, expect, test } from "bun:test";
import { maskMath, normalizeMath, scanMath } from "./math";
import { safeCut } from "./smooth";

const norm = (s: string) => normalizeMath(s).text;
const kinds = (s: string) => scanMath(s, true).spans.map((x) => s.slice(x.start, x.end));

describe("normalizeMath: delimiters", () => {
  test("the user's reply", () => {
    const reply =
      "Inline math: \\(E = mc^2\\)\n\nBlock math:\n$$\nE = mc^2\n$$\n\n```markdown\n$E = mc^2$\n```";
    expect(norm(reply)).toBe("Inline math: $$E = mc^2$$\n\nBlock math:\n$$\nE = mc^2\n$$\n\n```markdown\n$E = mc^2$\n```");
  });
  test("inline \\( \\) and $ $", () => {
    expect(norm("a \\(x^2\\) b")).toBe("a $$x^2$$ b");
    expect(norm("a $x^2$ b")).toBe("a $$x^2$$ b");
    expect(norm("$\\alpha$, $\\beta$.")).toBe("$$\\alpha$$, $$\\beta$$.");
  });
  test("display \\[ \\] on its own lines, and on one line", () => {
    expect(norm("\\[\nE = mc^2\n\\]")).toBe("$$\nE = mc^2\n$$");
    expect(norm("text\n\\[ E = mc^2 \\]\nmore")).toBe("text\n$$\nE = mc^2 \n$$\nmore");
    expect(norm("$$ E = mc^2 $$")).toBe("$$\nE = mc^2 \n$$");
  });
  test("display opener with content on the same line (align)", () => {
    expect(norm("$$\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}$$")).toBe(
      "$$\n\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}\n$$",
    );
  });
  test("display math in a list and a quote keeps the container", () => {
    expect(norm("- item\n  \\[ x^2 \\]\n- next")).toBe("- item\n  $$\n  x^2 \n  $$\n- next");
    expect(norm("> \\[\n> x\n> \\]")).toBe("> $$\n> x\n> $$");
    expect(norm("1. $$ y $$")).toBe("1. $$\n   y \n   $$");
  });
  test("blank lines inside a display formula are dropped (they would end the block)", () => {
    expect(norm("$$\na\n\nb\n$$")).toBe("$$\na\nb\n$$");
  });
  test("\\[ \\] inside a sentence is inline", () => {
    expect(norm("where \\[x\\] is")).toBe("where $$x$$ is");
  });
  test("in a table row, | inside a formula becomes \\vert", () => {
    expect(norm("| a | b |\n|---|---|\n| $|x|$ | \\(a \\| b\\) |")).toBe(
      "| a | b |\n|---|---|\n| $$\\vert x\\vert $$ | $$a \\vert  b$$ |",
    );
  });
});

describe("normalizeMath: code is never touched", () => {
  test("fences and spans", () => {
    const s = "```\n$x$ \\(y\\)\n```\nand `$a$` and ``\\(b\\)``";
    expect(norm(s)).toBe(s);
    expect(norm("~~~tex\n$$x$$\n~~~")).toBe("~~~tex\n$$x$$\n~~~");
  });
  test("an open fence runs to the end", () => {
    expect(norm("```\n$x$")).toBe("```\n$x$");
  });
  test("a fence inside a list", () => {
    const s = "- a\n  ```\n  $x$\n  ```\n- $y$";
    expect(norm(s)).toBe("- a\n  ```\n  $x$\n  ```\n- $$y$$");
  });
});

describe("money stays text", () => {
  for (const s of [
    "$5 and $10",
    "$5-$10",
    "from $20/month to $30",
    "It costs $1,200.50, or $3.5k.",
    "Pay $5.",
    "($5)",
    "a $ b $ c",
    "Prices: $10 and $20 per month",
    "$5 - $10 range",
  ]) {
    test(JSON.stringify(s), () => {
      expect(kinds(s)).toEqual([]);
      expect(norm(s)).toBe(s);
    });
  }
  test("an escaped \\$ is a dollar sign", () => {
    expect(kinds("\\$x$ and \\$5")).toEqual([]);
    expect(kinds("$a \\$ b$")).toEqual(["$a \\$ b$"]);
  });
  test("closing $ followed by a digit is not a closer", () => {
    expect(kinds("$x$5")).toEqual([]);
  });
  test("opening $ followed by a space is not an opener", () => {
    expect(kinds("$ x$")).toEqual([]);
  });
  test("closing $ after a space is not a closer", () => {
    expect(kinds("$x $")).toEqual([]);
  });
  test("price then a formula on the same line", () => {
    expect(kinds("It's $5 for $n$ items")).toEqual(["$n$"]);
  });
  test("single-dollar math is at most 120 characters", () => {
    expect(kinds("$" + "x".repeat(120) + "$")).toHaveLength(1);
    expect(kinds("$" + "x".repeat(121) + "$")).toEqual([]);
  });
});

describe("toSource maps back to the original", () => {
  test("positions after a rewritten formula", () => {
    const src = "a $x$ b";
    const n = normalizeMath(src);
    expect(n.text).toBe("a $$x$$ b");
    const at = n.text.indexOf("b");
    expect(n.toSource!(at)).toBe(src.indexOf("b"));
    expect(n.toSource!(n.text.length)).toBe(src.length);
    expect(n.toSource!(0)).toBe(0);
  });
  test("no math: no map", () => {
    expect(normalizeMath("plain $5 text").toSource).toBeNull();
  });
  test("monotonic", () => {
    const n = normalizeMath("x \\[ a \\] y\n$$ b $$\nz $c$ w");
    let last = -1;
    for (let i = 0; i <= n.text.length; i++) {
      const s = n.toSource!(i);
      expect(s).toBeGreaterThanOrEqual(last);
      last = s;
    }
  });
});

describe("streaming: safeCut holds formulas until they're closed", () => {
  // Every prefix of the text, cut at its end: the visible text never ends inside a formula.
  const visible = (t: string) => {
    const out: string[] = [];
    for (let n = 1; n <= t.length; n++) out.push(t.slice(0, safeCut(t.slice(0, n), n, false)));
    return out;
  };
  test("\\( … \\) shows whole", () => {
    const t = "Inline math: \\(E = mc^2\\) done";
    for (const v of visible(t)) {
      const open = v.indexOf("\\(");
      if (open >= 0) expect(v.includes("\\)")).toBe(true);
    }
    expect(safeCut("Inline math: \\(E = m", 19, false)).toBe("Inline math: ".length);
  });
  test("$$ block shows whole", () => {
    const t = "Block:\n$$\nE = mc^2\n$$\nafter";
    for (const v of visible(t)) {
      const n = (v.match(/\$\$/g) ?? []).length;
      expect(n % 2).toBe(0);
    }
  });
  test("single $ formula shows whole", () => {
    const t = "where $x^2 + y^2$ is";
    for (const v of visible(t)) {
      if (v.includes("$x")) expect(v.includes("y^2$")).toBe(true);
    }
  });
  test("a price isn't held once it's clear", () => {
    expect(safeCut("costs $5", 8, false)).toBe(6); // "$5" might still become "$5$"
    expect(safeCut("costs $5 and", 12, false)).toBe(12);
    expect(safeCut("$5 and $10 per", 14, false)).toBe(14);
    expect(safeCut("$5-$10 a", 8, false)).toBe(8);
  });
  test("a lone $ is released at the end of the line or after 120 characters", () => {
    expect(safeCut("the $HOME dir", 13, false)).toBe(4);
    expect(safeCut("the $HOME dir\nnext", 18, false)).toBe(18);
    const long = "the $HOME " + "x".repeat(130);
    expect(safeCut(long, long.length, false)).toBe(long.length);
  });
  test("final releases every hold", () => {
    expect(safeCut("a \\(x", 5, true)).toBe(5);
    expect(safeCut("a $$x", 5, true)).toBe(5);
  });
  test("a cut inside a complete formula moves past it", () => {
    const t = "a \\(x_1 + [y\\) b";
    expect(safeCut(t, 6, false)).toBe(t.indexOf(" b"));
  });
  test("syntax inside a formula doesn't hold the text after it", () => {
    const t = "see $[a, b)$ and more";
    expect(safeCut(t, t.length, false)).toBe(t.length);
  });
  test("a $ inside code doesn't hold", () => {
    expect(safeCut("run `echo $HOME` now", 20, false)).toBe(20);
    expect(safeCut("```sh\necho $x", 13, false)).toBe(13);
  });
});

describe("maskMath", () => {
  test("keeps length and newlines", () => {
    const t = "a $x_1$ b\n$$\nc\n$$";
    const m = maskMath(t, scanMath(t, true).spans);
    expect(m.length).toBe(t.length);
    expect(m).toBe("a xxxxx b\nxx\nx\nxx");
  });
});

describe("real replies", () => {
  test("the node's quadratic-formula reply (r9 check, 2026-12-22)", () => {
    const t = "\\(x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}\\)\n\n\\[ x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} \\]\n\nThe price is $5.";
    expect(scanMath(t, true).spans.map((s) => s.kind)).toEqual(["\\(", "\\["]);
    expect(norm(t)).toBe("$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$\n\n$$\nx = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a} \n$$\n\nThe price is $5.");
  });
});
