// Citations and site names, with real replies (INF-1 r12). Markdown goes through the same parser Streamdown uses
// (remark + GFM → rehype), then citeMarkers; `show` then renders it as text the way SourceGroup decides:
// a chip as "[Name +n]", a link as "<its words>".
import { describe, expect, test } from "bun:test";
import remarkRehype from "remark-rehype";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { Source } from "./api";
import { citeMarkers, fenceMarkers, findMarkers, isSiteLabel, linkGroupSources, markerHold, markerSources, markersToLinks } from "./citations";
import { linkId, plainSnippet, registrable, siteLetter, siteName, sourceIndex } from "./sites";
import { safeCut } from "./smooth";

type N = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: N[] };

function tree(md: string): N {
  const p = unified().use(remarkParse).use(remarkGfm).use(remarkRehype);
  const t = p.runSync(p.parse(md)) as unknown as N;
  citeMarkers()(t);
  return t;
}

const label = (list: Source[]) => `[${siteName(list[0]!.url, { title: list[0]!.title })}${list.length > 1 ? ` +${list.length - 1}` : ""}]`;

/** The text a reader sees, block by block (paragraphs, cells, items), as SourceGroup renders it. */
function show(md: string, sources: Source[]): string[] {
  const find = sourceIndex(sources);
  const byId = (id: string) => sources.find((s) => s.id === id) ?? null;
  const old = !sources.some((s) => s.id);
  const render = (n: N): string => {
    if (n.type === "text") return n.value ?? "";
    if (n.tagName === "a") return `<${(n.children ?? []).map(render).join("")}>`;
    if (n.tagName === "source-group") {
      if (n.properties?.dataIds !== undefined) {
        const list = markerSources(String(n.properties.dataIds).split(","), byId);
        return list.length ? label(list) : "";
      }
      const list = old ? linkGroupSources(n.children ?? [], (h) => find(h)) : null;
      return list ? label(list) : (n.children ?? []).map(render).join("");
    }
    return (n.children ?? []).map(render).join("");
  };
  const out: string[] = [];
  const walk = (n: N) => {
    if (n.tagName === "p" || n.tagName === "th" || n.tagName === "td" || (n.tagName === "li" && !n.children?.some((c) => c.tagName === "p"))) {
      out.push(render(n).trim());
      return;
    }
    n.children?.forEach(walk);
  };
  walk(tree(md));
  return out;
}

const src = (url: string, title = "", id?: string): Source => ({ url, title, ...(id ? { id } : {}) });

const openai = [
  src("https://www.theverge.com/news/openai-gpt-6?email_hash=abc123", "OpenAI launches GPT-6 | The Verge"),
  src("https://openai.com/index/gpt-6-for-everyone/", "GPT-6 for everyone"),
  src("https://openai.com/index/how-we-built-intelligent-ui/?source=newscura", "How we built Intelligent UI in ChatGPT"),
];
const numbered = openai.map((s, i) => ({ ...s, id: `S${i + 1}` }));

describe("the model's markers", () => {
  test("one chip per run; the space before it goes (the chip has its own gap)", () => {
    expect(show("The interface is generated as the answer streams. [S2, S3]", numbered)).toEqual(["The interface is generated as the answer streams.[OpenAI +1]"]);
    expect(show("He died at age 96. [S1][S2] Later [S3]; also [S2;S3].", numbered)).toEqual(["He died at age 96.[The Verge +1] Later[OpenAI]; also[OpenAI +1]."]);
    expect(show("See the page).[S1, S2] Next.", numbered)).toEqual(["See the page).[The Verge +1] Next."]);
    expect(show("Twice ([S2]) here, and [S2], [S3].", numbered)).toEqual(["Twice[OpenAI] here, and[OpenAI +1]."]);
  });

  test("the same page twice counts once; unknown numbers are dropped quietly", () => {
    expect(show("A [S2, S2, S99].", numbered)).toEqual(["A[OpenAI]."]);
    expect(show("B [S99].", numbered)).toEqual(["B."]);
  });

  test("never in code, a link's text or destination, or lowercase/odd forms", () => {
    expect(show("Array `x[S1]` and [S2](https://example.com/a) and [see [S3]](https://example.com/b).", numbered)).toEqual([
      "Array x[S1] and <S2> and <see [S3]>.",
    ]);
    expect(show("[s1] [S] [Sx1] [Section 3]", numbered)).toEqual(["[s1] [S] [Sx1] [Section 3]"]);
    expect(show("```bash\necho [S1]\n```", numbered)).toEqual([]);
  });

  test("never inside a formula", () => {
    const t: N = { type: "root", children: [{ type: "element", tagName: "p", children: [
      { type: "text", value: "Index " },
      { type: "element", tagName: "span", properties: { className: ["katex"] }, children: [{ type: "text", value: "a[S1]" }] },
      { type: "element", tagName: "code", properties: { className: ["language-math", "math-inline"] }, children: [{ type: "text", value: "b[S2]" }] },
      { type: "text", value: " ok [S3]" },
    ] }] };
    citeMarkers()(t);
    const p = t.children![0]!;
    expect(p.children!.filter((c) => c.tagName === "source-group").map((c) => c.properties?.dataIds)).toEqual(["S3"]);
    expect(JSON.stringify(p)).toContain("a[S1]");
    expect(JSON.stringify(p)).toContain("b[S2]");
  });

  test("under a table on their own line, and in a list", () => {
    const md = "| A | B |\n|---|---|\n| 1 | 2 |\n\n[S1][S2][S3]\n\n- Prices doubled. [S1]";
    expect(show(md, numbered)).toEqual(["A", "B", "1", "2", "[The Verge +2]", "Prices doubled.[The Verge]"]);
    const t = tree("[S1][S2]");
    expect(t.children![0]!.children![0]!.properties?.dataStart).toBe("");
  });

  test("agrees with the server's parser (citedIds) on what counts", () => {
    const ids = (s: string) => findMarkers(s).flatMap((r) => r.ids);
    expect(ids("He died in 2026. [S4, S5] More [S4][S6]; and [S7;S8].")).toEqual(["S4", "S5", "S4", "S6", "S7", "S8"]);
    expect(ids("A [S2](https://example.com).")).toEqual([]);
    expect(ids("[s1] [S] [Sx1] [Section 3]")).toEqual([]);
  });
});

describe("normal links keep their words", () => {
  test("the user's reply: a new reply's links are links, with their brackets", () => {
    const md =
      "The interface is generated as the answer streams. ([Launch announcement](https://openai.com/index/gpt-6-for-everyone/), [technical explanation](https://openai.com/index/how-we-built-intelligent-ui/))";
    const want = ["The interface is generated as the answer streams. (<Launch announcement>, <technical explanation>)"];
    expect(show(md, numbered)).toEqual(want);
    // An older reply (no numbers) too: these links don't name the site.
    expect(show(md, openai)).toEqual(want);
  });

  test("the three table cells: headings and a linked price stay as written", () => {
    const sources = [
      src("https://docs.mistral.ai/models/mistral-5-nano", "Mistral 5 Nano | Mistral Docs"),
      src("https://www.anthropic.com/claude/opus", "Claude Opus 5.5"),
      src("https://mistral.ai/news/mistral-5/", "Mistral 5"),
    ];
    const md = [
      "| | [Mistral 5 Nano](https://docs.mistral.ai/models/mistral-5-nano) | [Claude Opus 5.5](https://www.anthropic.com/claude/opus) |",
      "|---|---|---|",
      "| API price | [$0.105 input / $0.30 output](https://mistral.ai/news/mistral-5/) | $5 / $25 |",
    ].join("\n");
    const want = ["", "<Mistral 5 Nano>", "<Claude Opus 5.5>", "API price", "<$0.105 input / $0.30 output>", "$5 / $25"];
    expect(show(md, sources)).toEqual(want);
    expect(show(md, sources.map((s, i) => ({ ...s, id: `S${i + 1}` })))).toEqual(want);
  });

  test("a link in a running sentence stays a link", () => {
    const sources = [src("https://www.tomshardware.com/pc-components/ram/ddr5-prices", "DDR5 prices keep climbing | Tom's Hardware")];
    expect(show("See this [third-party comparison](https://www.tomshardware.com/pc-components/ram/ddr5-prices) for details.", sources)).toEqual([
      "See this <third-party comparison> for details.",
    ]);
  });
});

describe("older replies (no numbers): only links named after the site", () => {
  const sources = [src("https://github.com/a/b", "a/b"), src("https://en.wikipedia.org/wiki/DDR5_SDRAM", "DDR5 SDRAM - Wikipedia"), src("https://www.npr.org/x", "x")];
  test("site-name links become one chip; parentheses and separators go with them", () => {
    expect(show("Prices rose. [NPR](https://www.npr.org/x)", sources)).toEqual(["Prices rose. [NPR]"]);
    expect(show("Prices rose. ([NPR](https://www.npr.org/x), [Wikipedia](https://en.wikipedia.org/wiki/DDR5_SDRAM))", sources)).toEqual(["Prices rose. [NPR +1]"]);
    expect(show("[GitHub](https://github.com/a/b) [en.wikipedia.org](https://en.wikipedia.org/wiki/DDR5_SDRAM) [npr.org](https://www.npr.org/x)", sources)).toEqual(["[GitHub +2]"]);
  });
  test("a run with any other link, or a link that isn't a source, stays as written", () => {
    expect(show("Rose. ([NPR](https://www.npr.org/x), [notes](https://other.example.net/n))", sources)).toEqual(["Rose. (<NPR>, <notes>)"]);
    expect(show("Rose. [NPR](https://www.npr.org/other)", sources)).toEqual(["Rose. <NPR>"]);
  });
  test("in a reply with numbers, even a site-name link is a link", () => {
    expect(show("Rose. [NPR](https://www.npr.org/x)", sources.map((s, i) => ({ ...s, id: `S${i + 1}` })))).toEqual(["Rose. <NPR>"]);
  });
  test("what counts as the site's own name", () => {
    expect(isSiteLabel("NPR", "https://www.npr.org/x")).toBe(true);
    expect(isSiteLabel("The Verge", "https://www.theverge.com/x")).toBe(true);
    expect(isSiteLabel("openai.com", "https://openai.com/index/x")).toBe(true);
    expect(isSiteLabel("OpenAI", "https://openai.com/index/x")).toBe(true);
    expect(isSiteLabel("Mistral 5 Nano", "https://docs.mistral.ai/models/mistral-5-nano")).toBe(false);
    expect(isSiteLabel("Apple Newsroom", "https://www.apple.com/newsroom/")).toBe(false);
    expect(isSiteLabel("Launch announcement", "https://openai.com/index/gpt-6-for-everyone/")).toBe(false);
  });
});

describe("fences, copying and streaming", () => {
  test("a marker right after a closing fence goes to its own line", () => {
    const md = "```bash\necho [S1]\n```[S7]\n\nText [S2]";
    const f = fenceMarkers(md);
    expect(f.text).toBe("```bash\necho [S1]\n```\n[S7]\n\nText [S2]");
    expect(f.inserted).toEqual([21]);
    const sources = [src("https://a.example.org/", "", "S2"), src("https://github.com/x/y", "", "S7")];
    expect(show(f.text, sources)).toEqual(["[GitHub]", "Text[example.org]"]);
    // An opening fence with "[S7]" as its info string, or one never closed: unchanged.
    expect(fenceMarkers("```[S7]\ncode\n```").text).toBe("```[S7]\ncode\n```");
    expect(fenceMarkers("```\ncode [S1]").text).toBe("```\ncode [S1]");
  });

  test("copying: markers become Markdown links, not in code; unknown ones go", () => {
    const byId = (id: string) => numbered.find((s) => s.id === id) ?? null;
    expect(markersToLinks("It streams. [S2, S3] Done [S99].", byId)).toBe(
      "It streams. ([OpenAI](https://openai.com/index/gpt-6-for-everyone/), [OpenAI](https://openai.com/index/how-we-built-intelligent-ui/?source=newscura)) Done.",
    );
    expect(markersToLinks("Use `a[S1]`.\n\n```\nb [S1]\n```[S1]", byId)).toBe(
      "Use `a[S1]`.\n\n```\nb [S1]\n```\n([The Verge](https://www.theverge.com/news/openai-gpt-6?email_hash=abc123))",
    );
    expect(markersToLinks("No markers.", byId)).toBe("No markers.");
  });

  test("streaming: a marker still arriving never shows half", () => {
    expect(markerHold("It rose. [")).toBe(9);
    expect(markerHold("It rose. [S")).toBe(9);
    expect(markerHold("It rose. [S3, S")).toBe(9);
    expect(markerHold("It rose. [S3]")).toBe(9);
    expect(markerHold("It rose. [S3][S")).toBe(9);
    expect(markerHold("It rose ([S3")).toBe(8);
    expect(markerHold("It rose. [S3].")).toBe(-1);
    expect(markerHold("It rose.")).toBe(-1);
    // safeCut: waits at the marker while it arrives, and shows a complete one whole.
    expect(safeCut("It rose. [S3, S", 15, false)).toBeLessThanOrEqual(9);
    expect(safeCut("It rose. [S3, S5] and fell.", 12, false)).toBeGreaterThanOrEqual(17);
    expect(safeCut("It rose. [S3, S", 15, true)).toBe(15);
  });
});

describe("site names", () => {
  test("common sites, subdomains and the registrable part", () => {
    expect(siteName("https://en.wikipedia.org/wiki/X")).toBe("Wikipedia");
    expect(siteLetter(siteName("https://en.wikipedia.org/wiki/X"))).toBe("W");
    expect(siteName("https://github.com/a/b")).toBe("GitHub");
    expect(siteName("https://www.npr.org/2026/12/01/x")).toBe("NPR");
    expect(siteName("https://developer.mozilla.org/en-US/docs/Web")).toBe("MDN");
    expect(siteName("https://openai.com/index/x")).toBe("OpenAI");
    expect(siteName("https://www.theverge.com/x")).toBe("The Verge");
    expect(siteLetter("The Verge")).toBe("V");
    expect(siteName("https://news.example-shop.co.uk/a")).toBe("example-shop.co.uk");
    expect(registrable("www.bbc.co.uk")).toBe("bbc.co.uk");
  });
  test("from a title's last part when it names the site", () => {
    expect(siteName("https://vdf.ai/blog/strata", { title: "Strata LLM Engine: Requirements | VDF.AI" })).toBe("VDF.AI");
    expect(siteName("https://www.rampricesdb.ai/ddr5", { text: "RAMPricesDB" })).toBe("RAMPricesDB");
    expect(siteName("https://www.rampricesdb.ai/ddr5", { text: "a price tracker" })).toBe("rampricesdb.ai");
  });
  test("snippets in the card: plain text", () => {
    expect(plainSnippet("**Short answer:** * **The MoE model is larger than your VRAM:** use Strata.")).toBe("Short answer: The MoE model is larger than your VRAM: use Strata.");
    expect(plainSnippet("The summary box: |Qwen4 | RTX 5090 |llama.cpp | | --- | --- | --- | |Prefill | **3,520 tok/s** |")).toBe("The summary box: |Qwen4 | RTX 5090 |llama.cpp | Prefill | 3,520 tok/s |");
    expect(plainSnippet("## Setup\n- Install `strata`\n- Run _it_")).toBe("Setup Install strata Run it");
  });
  test("links compare without tracking parameters, fragment or www", () => {
    expect(linkId("https://www.example.com/a/?utm_source=x&id=3#top")).toBe(linkId("https://example.com/a?id=3"));
    expect(linkId("https://example.com/a?id=3")).not.toBe(linkId("https://example.com/a?id=4"));
  });
  test("host + path only when exactly one source has it", () => {
    const find = sourceIndex([src("https://x.org/p?v=1"), src("https://x.org/p?v=2"), src("https://y.org/q?a=1")]);
    expect(find("https://x.org/p")).toBeNull();
    expect(find("https://y.org/q")?.url).toBe("https://y.org/q?a=1");
    expect(find("https://x.org/p?v=2")?.url).toBe("https://x.org/p?v=2");
  });
});
