import { describe, expect, test } from "bun:test";
import { sourcesOf, type StoredSteps } from "../src/steps.ts";
import { citedIds, numberedSources, SourceIds, sourceKey } from "../src/web/source-ids.ts";

const search = (items: Array<[string | undefined, string, string?]>): StoredSteps => ({ v: 1, turns: [{ text: "", calls: [{ id: "c", name: "web_search", args: {}, at: 0 }], results: [
  { id: "c", name: "web_search", isError: false, content: "", ms: 1, view: { kind: "search", query: "q", results: items.map(([id, url, snippet]) => ({ title: `T ${id ?? "-"}`, url, published: null, ...(snippet ? { snippet } : {}), ...(id ? { id } : {}) })) } },
] }] });

describe("source numbers", () => {
  test("a page keeps its number, whatever its tracking parameters; other pages get new ones", () => {
    const ids = new SourceIds();
    expect(ids.idFor("https://openai.com/index/how-we-built-intelligent-ui?source=newscura")).toBe("S1");
    expect(ids.idFor("https://openai.com/index/how-we-built-intelligent-ui?_rsc=bRrkCL7F")).toBe("S1");
    expect(ids.idFor("http://www.openai.com/index/how-we-built-intelligent-ui/")).toBe("S1");
    expect(ids.idFor("https://www.youtube.com/watch?v=aaa")).toBe("S2");
    expect(ids.idFor("https://www.youtube.com/watch?v=bbb")).toBe("S3");
    expect(ids.idFor("https://t.co/x", "https://example.com/final")).toBe("S4");
    expect(ids.idFor("https://example.com/final")).toBe("S4");
    expect(sourceKey("nonsense")).toBeNull();
  });

  test("numbers go on across a chat, and earlier pages keep theirs", () => {
    const ids = new SourceIds();
    ids.addSteps(search([["S1", "https://a.example.com/"], ["S7", "https://b.example.com/x"], [undefined, "https://old.example.com/"]]));
    expect(ids.idFor("https://b.example.com/x")).toBe("S7");
    expect(ids.idFor("https://c.example.com/")).toBe("S8");
    expect(ids.idFor("https://old.example.com/")).toBe("S9");
  });

  test("citations are read from text, not from code or links", () => {
    expect(citedIds("He died in 2026. [S4, S5] More [S4][S6]; and [S7;S8].")).toEqual(["S4", "S5", "S6", "S7", "S8"]);
    expect(citedIds("Array `x[S1]` and [S2](https://example.com).")).toEqual([]);
    expect(citedIds("```bash\necho [S1]\n```[S7]\n\nText [S2]")).toEqual(["S7", "S2"]);
    expect(citedIds("```\nunclosed [S1]")).toEqual([]);
    expect(citedIds("[s1] [S] [Sx1] [Section 3]")).toEqual([]);
  });

  test("sources: the cited ones in order, also from earlier replies; unknown numbers are dropped", () => {
    const now = search([["S3", "https://a.example.com/", "About A"], ["S4", "https://b.example.com/"], ["S5", "https://c.example.com/"]]);
    const earlier = numberedSources(search([["S1", "https://first.example.com/"]]));
    expect(sourcesOf(now, "One [S4]. Two [S3, S99]. Before [S1].", earlier)).toEqual([
      { title: "T S4", url: "https://b.example.com/", id: "S4" }, { title: "T S3", url: "https://a.example.com/", snippet: "About A", id: "S3" }, { title: "T S1", url: "https://first.example.com/", id: "S1" },
    ]);
    expect(sourcesOf(null, "Again [S1].", earlier).map((s) => s.id)).toEqual(["S1"]);
  });

  test("a linked price or heading is no citation: without numbers the old rules apply", () => {
    const s = search([["S1", "https://docs.mistral.ai/models/mistral-5-nano"], ["S2", "https://mistral.ai/news/mistral-5/"]]);
    const table = "| | [Mistral 5 Nano](https://docs.mistral.ai/models/mistral-5-nano) |\n|---|---|\n| API price | [$0.105 input / $0.30 output](https://mistral.ai/news/mistral-5/) |";
    expect(citedIds(table)).toEqual([]);
    expect(sourcesOf(s, table).map((x) => x.url)).toEqual(["https://docs.mistral.ai/models/mistral-5-nano", "https://mistral.ai/news/mistral-5/"]);
  });
});
