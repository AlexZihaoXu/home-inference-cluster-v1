import { describe, expect, test } from "bun:test";
import { FallbackSearchProvider } from "../src/web/fallback.ts";
import { SearchError, type SearchProvider, type SearchResult } from "../src/web/search.ts";

class Fake implements SearchProvider {
  calls = 0;
  constructor(readonly name: string, private readonly answer: () => SearchResult[]) {}
  async search(): Promise<SearchResult[]> {
    this.calls++;
    return this.answer();
  }
}
const one: SearchResult[] = [{ title: "t", url: "https://e.com/", published: null, snippet: "" }];

describe("fallback chain", () => {
  test("uses the first provider that answers; empty is an answer", async () => {
    const a = new Fake("a", () => []);
    const b = new Fake("b", () => one);
    const f = new FallbackSearchProvider([a, b]);
    expect(await f.search("q", { numResults: 5 })).toEqual([]);
    expect(b.calls).toBe(0);
    expect(f.lastUsed).toBe("a");
  });

  test("falls back on rate limit and skips the limited provider for a while", async () => {
    let t = 0;
    const why: string[] = [];
    const a = new Fake("parallel", () => { throw new SearchError("rate_limited", "limited"); });
    const b = new Fake("keenable", () => one);
    const f = new FallbackSearchProvider([a, b], { skipMs: 1000, now: () => t, onFallback: (x, y) => why.push(`${x}->${y}`) });
    expect(await f.search("q", { numResults: 5 })).toEqual(one);
    expect(f.lastUsed).toBe("keenable");
    expect(why).toEqual(["parallel->keenable"]);
    await f.search("q", { numResults: 5 });
    expect(a.calls).toBe(1);
    t = 1001;
    await f.search("q", { numResults: 5 });
    expect(a.calls).toBe(2);
  });

  test("falls back on other errors too; reports rate_limited only when all were limited", async () => {
    const failing = new Fake("a", () => { throw new SearchError("failed", "down"); });
    const limited = new Fake("b", () => { throw new SearchError("rate_limited", "busy"); });
    await expect(new FallbackSearchProvider([failing, limited]).search("q", { numResults: 5 })).rejects.toMatchObject({ kind: "failed" });
    const l1 = new Fake("a", () => { throw new SearchError("rate_limited", "x"); });
    const l2 = new Fake("b", () => { throw new SearchError("rate_limited", "y"); });
    await expect(new FallbackSearchProvider([l1, l2]).search("q", { numResults: 5 })).rejects.toMatchObject({ kind: "rate_limited" });
  });
});
